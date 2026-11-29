#!/usr/bin/env python3
"""Create a stopped NiFi 2.13 managed-delivery reference group. No external packages."""
import argparse
import getpass
import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request


class NiFi:
    def __init__(self, url, token, context=None):
        self.url, self.token, self.context = url.rstrip('/'), token, context

    def request(self, method, path, data=None):
        payload = None if data is None else json.dumps(data).encode()
        request = urllib.request.Request(self.url + '/nifi-api' + path, data=payload, method=method,
                                        headers={'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(request, context=self.context, timeout=60) as response:
                raw = response.read(4 * 1024 * 1024)
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            # Never print response bodies: submitted configuration may contain secrets.
            raise RuntimeError(f'NiFi API {method} {path.split("?")[0]} failed: HTTP {error.code}') from None


def build(api, modeller_origin, channel, credential):
    if not re.fullmatch('[a-f0-9]{64}', channel):
        raise ValueError('A 64-character channel identifier is required')
    if not re.fullmatch(r'mng_[a-f0-9]{64}\.[a-f0-9]{64}', credential):
        raise ValueError('A managed delivery credential is required')
    origin = urllib.parse.urlsplit(modeller_origin)
    if not origin.hostname or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ('', '/'):
        raise ValueError('Use an origin without a path or credentials')
    if origin.scheme != 'https' and not (origin.scheme == 'http' and origin.hostname in ('localhost', '127.0.0.1')):
        raise ValueError('HTTPS is required outside the isolated loopback fixture')
    root = api.request('GET', '/flow/process-groups/root')['processGroupFlow']['id']
    group = api.request('POST', f'/process-groups/{root}/process-groups', {
        'revision': {'version': 0}, 'component': {'name': 'openEHR Modeller managed delivery', 'position': {'x': 0, 'y': 0}}})['component']['id']
    context = api.request('POST', '/parameter-contexts', {'revision': {'version': 0}, 'component': {
        'name': 'Modeller managed delivery ' + group,
        'parameters': [{'parameter': {'name': 'modeller.authorization', 'sensitive': True, 'value': 'Bearer ' + credential}}]}})['component']['id']
    current = api.request('GET', '/process-groups/' + group)
    api.request('PUT', '/process-groups/' + group, {'revision': current['revision'], 'component': {'id': group, 'parameterContext': {'id': context}}})
    processors, ports, connections = {}, {}, {}

    def processor(name, short_type, properties, auto=()):
        entity = api.request('POST', f'/process-groups/{group}/processors', {'revision': {'version': 0}, 'component': {
            'name': name, 'type': 'org.apache.nifi.processors.standard.' + short_type,
            'bundle': {'group': 'org.apache.nifi', 'artifact': 'nifi-standard-nar', 'version': '2.13.0'},
            'position': {'x': 300, 'y': len(processors) * 140}}})
        component = entity['component']
        # Use returned descriptor keys, so display-name/API-key differences are explicit.
        descriptors = component.get('config', {}).get('descriptors', {})
        keys = {value.get('displayName', key): key for key, value in descriptors.items()}
        props = {keys.get(key, key): value for key, value in properties.items()}
        config = {'properties': props, 'schedulingPeriod': '1 sec', 'concurrentlySchedulableTaskCount': 1,
                  'penaltyDuration': '30 sec', 'autoTerminatedRelationships': list(auto)}
        if 'Authorization' in props:
            config['sensitiveDynamicPropertyNames'] = ['Authorization']
        api.request('PUT', '/processors/' + component['id'], {'revision': entity['revision'], 'component': {'id': component['id'], 'config': config}})
        processors[name] = component['id']
        return component['id']

    def port(name, kind):
        component = api.request('POST', f'/process-groups/{group}/{kind}-ports', {'revision': {'version': 0}, 'component': {
            'name': name, 'position': {'x': 850 if kind == 'output' else 0, 'y': len(ports) * 140}}})['component']
        ports[name] = {'id': component['id'], 'type': kind.upper() + '_PORT', 'groupId': group}
        return ports[name]

    def connect(name, source, destination, relationships=None):
        def endpoint(value):
            return value if isinstance(value, dict) else {'id': value, 'type': 'PROCESSOR', 'groupId': group}
        component = {'name': name, 'source': endpoint(source), 'destination': endpoint(destination),
                     'selectedRelationships': relationships or [], 'backPressureObjectThreshold': 100,
                     'backPressureDataSizeThreshold': '64 MB', 'flowFileExpiration': '0 sec'}
        entity = api.request('POST', f'/process-groups/{group}/connections', {'revision': {'version': 0}, 'component': component})
        connections[name] = entity['component']['id']

    incoming = port('Source payloads', 'input')
    done = port('Delivered receipts', 'output')
    no_output = port('Completed without output', 'output')
    rejected = port('Rejected receipts', 'output')
    review = port('Operator review', 'output')
    common = {'Authorization': '#{modeller.authorization}', 'Response Redirects Enabled': 'False',
              'Connection Timeout': '10 sec', 'Socket Read Timeout': '60 sec', 'Response Cache Enabled': 'false'}
    submit = processor('Submit managed delivery', 'InvokeHTTP', {**common, 'HTTP Method': 'POST',
        'HTTP URL': modeller_origin.rstrip('/') + '/chat/api/managed/v1/channels/' + channel + '/submissions',
        'Request Content-Type': 'application/octet-stream', 'Idempotency-Key': '${modeller.event}', 'Request Body Enabled': 'true'}, ['Original'])
    parse = processor('Read receipt', 'EvaluateJsonPath', {'Destination': 'flowfile-attribute', 'Return Type': 'scalar',
        'modeller.status': '$.status', 'modeller.submission': '$.submissionId'})
    route = processor('Route delivery outcome', 'RouteOnAttribute', {'Routing Strategy': 'Route to Property name',
        'delivered': "${modeller.status:equals('DELIVERED')}", 'empty': "${modeller.status:equals('COMPLETED_NO_OUTPUT')}",
        'failed': "${modeller.status:equals('FAILED')}", 'review': "${modeller.status:equals('REQUIRES_REVIEW')}",
        'pending': "${modeller.status:matches('ACCEPTED|PROCESSING|HELD')}"})
    poll = processor('Poll managed receipt', 'InvokeHTTP', {**common, 'HTTP Method': 'GET',
        'HTTP URL': modeller_origin.rstrip('/') + '/chat/api/managed/v1/channels/' + channel + '/submissions/${modeller.submission}', 'Request Body Enabled': 'false'}, ['Original'])
    poll_delay = processor('Bounded receipt polling', 'RetryFlowFile', {'Retry Attribute': 'modeller.poll.attempt', 'Maximum Retries': '2880', 'Penalize Retries': 'true'})
    submit_retry = processor('Bounded submission retry', 'RetryFlowFile', {'Retry Attribute': 'modeller.submit.attempt', 'Maximum Retries': '20', 'Penalize Retries': 'true'})
    poll_retry = processor('Bounded poll transport retry', 'RetryFlowFile', {'Retry Attribute': 'modeller.poll.transport.attempt', 'Maximum Retries': '20', 'Penalize Retries': 'true'})
    submit_4xx = processor('Classify submission HTTP errors', 'RouteOnAttribute', {'Routing Strategy': 'Route to Property name', 'busy': "${invokehttp.status.code:equals('429')}"})
    poll_4xx = processor('Classify poll HTTP errors', 'RouteOnAttribute', {'Routing Strategy': 'Route to Property name', 'busy': "${invokehttp.status.code:equals('429')}"})
    check = processor('Require stable event identity', 'RouteOnAttribute', {'Routing Strategy': 'Route to Property name', 'valid': "${modeller.event:matches('^[!-~]{1,160}$')}"})
    connect('source', incoming, check)
    connect('identified', check, submit, ['valid']); connect('identity required', check, review, ['unmatched'])
    for name, source in [('submit', submit), ('poll', poll)]:
        connect(name + ' receipt', source, parse, ['Response'])
        connect(name + ' transport failure', source, submit_retry if name == 'submit' else poll_retry, ['Failure', 'Retry'])
        connect(name + ' HTTP error', source, submit_4xx if name == 'submit' else poll_4xx, ['No Retry'])
    connect('receipt parsed', parse, route, ['matched']); connect('receipt invalid', parse, review, ['failure', 'unmatched'])
    connect('delivered', route, done, ['delivered']); connect('no output', route, no_output, ['empty'])
    connect('rejected', route, rejected, ['failed']); connect('review required', route, review, ['review', 'unmatched'])
    connect('pending', route, poll_delay, ['pending']); connect('poll again', poll_delay, poll, ['retry'])
    for name, retry, target, errors in [('submit', submit_retry, submit, submit_4xx), ('poll', poll_retry, poll, poll_4xx)]:
        connect(name + ' busy', errors, retry, ['busy']); connect(name + ' permanent error', errors, review, ['unmatched'])
        connect(name + ' retry', retry, target, ['retry'])
        connect(name + ' exhausted', retry, review, ['retries_exceeded', 'failure'])
    connect('poll deadline', poll_delay, review, ['retries_exceeded', 'failure'])
    return {'groupId': group, 'parameterContextId': context, 'processors': processors, 'ports': ports, 'connections': connections}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--nifi', required=True, help='HTTPS NiFi origin, without /nifi')
    parser.add_argument('--modeller', required=True, help='HTTPS Modeller origin')
    parser.add_argument('--channel', required=True)
    parser.add_argument('--ca-file', help='Approved CA bundle for NiFi TLS')
    args = parser.parse_args()
    url = urllib.parse.urlsplit(args.nifi)
    if url.scheme != 'https' or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment:
        parser.error('Use the HTTPS NiFi origin without credentials or path')
    try:
        context = ssl.create_default_context(cafile=args.ca_file)
        admin = getpass.getpass('NiFi administrator API bearer token (hidden): ')
        credential = getpass.getpass('Managed channel credential (hidden): ')
        result = build(NiFi(args.nifi, admin, context), args.modeller, args.channel, credential)
        print(json.dumps({'groupId': result['groupId'], 'state': 'STOPPED', 'next': 'Review validation and wire source/output ports before starting. Supply a stable modeller.event attribute.'}, indent=2))
    except Exception as error:
        parser.exit(1, f'{type(error).__name__}: Configuration failed; review the stopped NiFi group. No credentials printed.\n')


if __name__ == '__main__':
    main()
