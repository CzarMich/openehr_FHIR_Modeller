#!/usr/bin/env python3
"""Actual pinned NiFi processors -> private HTTP/inbox fixture, with retry and receipts."""
import importlib.util
import json
import os
import pathlib
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

repo = pathlib.Path(__file__).resolve().parents[2]
image = 'apache/nifi:2.13.0@sha256:2a5dfd6edfe780ac2cfce75db5532edc988f0e566f17fa9e426c37a79284003c'
name = 'modeller-nifi-fixture-' + secrets.token_hex(5)
root = pathlib.Path(tempfile.mkdtemp(prefix='modeller-nifi-fixture-'))
node = None
try:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
    password = secrets.token_urlsafe(32)
    envfile = root / 'nifi.env'
    envfile.write_text(f'NIFI_WEB_HTTPS_PORT={port}\nNIFI_WEB_HTTPS_HOST=127.0.0.1\nSINGLE_USER_CREDENTIALS_USERNAME=fixture-admin\nSINGLE_USER_CREDENTIALS_PASSWORD={password}\nNIFI_JVM_HEAP_INIT=512m\nNIFI_JVM_HEAP_MAX=1g\n')
    envfile.chmod(0o600)
    subprocess.run(['docker', 'run', '-d', '--name', name, '--hostname', 'localhost', '--network', 'host', '--memory=2g', '--cpus=2', '--env-file', str(envfile), image], check=True, stdout=subprocess.DEVNULL)
    origin = f'https://localhost:{port}'
    deadline = time.monotonic() + 300
    while True:
        try:
            # Disposable, known local container only: capture its generated certificate,
            # then verify all API traffic against that exact trust anchor.
            cert = ssl.get_server_certificate(('localhost', port))
            context = ssl.create_default_context(cadata=cert)
            login = urllib.request.Request(origin + '/nifi-api/access/token', data=urllib.parse.urlencode({'username':'fixture-admin','password':password}).encode(), method='POST', headers={'Content-Type':'application/x-www-form-urlencoded'})
            with urllib.request.urlopen(login, context=context, timeout=5) as response:
                token = response.read().decode()
            break
        except Exception:
            if time.monotonic() > deadline: raise RuntimeError('Disposable NiFi startup timed out') from None
            time.sleep(2)
    node = subprocess.Popen(['node', str(repo/'chat/test/nifi-managed-server.mjs'), str(root/'ready.json')], cwd=repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        if (root/'ready.json').exists(): break
        if node.poll() is not None: raise RuntimeError('Private intake fixture did not start')
        time.sleep(.1)
    ready=json.loads((root/'ready.json').read_text())
    spec=importlib.util.spec_from_file_location('managed_flow',repo/'examples/nifi/create-managed-flow.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    api=module.NiFi(origin,token,context)
    flow=module.build(api,ready['origin'],ready['channel'],ready['token'])
    group=flow['groupId']
    # The installed recipe remains stopped. Supply an explicitly synthetic source
    # only in this disposable fixture; no source/delete/write database operations.
    generator=api.request('POST',f'/process-groups/{group}/processors',{'revision':{'version':0},'component':{'name':'Synthetic source','type':'org.apache.nifi.processors.standard.GenerateFlowFile','bundle':{'group':'org.apache.nifi','artifact':'nifi-standard-nar','version':'2.13.0'},'position':{'x':0,'y':0}}})
    gid=generator['component']['id']
    api.request('PUT','/processors/'+gid,{'revision':generator['revision'],'component':{'id':gid,'config':{'properties':{'Custom Text':'[{"patient":"SYNTHETIC-NIFI-ONLY","value":12}]','Data Format':'Text','modeller.event':'synthetic-source:fixed-event-1'},'schedulingPeriod':'1 sec'}}})
    api.request('POST',f'/process-groups/{group}/connections',{'revision':{'version':0},'component':{'source':{'id':gid,'type':'PROCESSOR','groupId':group},'destination':{'id':flow['processors']['Require stable event identity'],'type':'PROCESSOR','groupId':group},'selectedRelationships':['success'],'backPressureObjectThreshold':10,'backPressureDataSizeThreshold':'1 MB','flowFileExpiration':'0 sec'}})
    for pid in [*flow['processors'].values(),gid]:
        component=api.request('GET','/processors/'+pid)['component']
        if component.get('validationStatus') == 'INVALID':
            raise RuntimeError('Invalid reference processor '+component['name']+': '+json.dumps(component.get('validationErrors')))
    for pid in flow['processors'].values():
        current=api.request('GET','/processors/'+pid)
        api.request('PUT','/processors/'+pid+'/run-status',{'revision':current['revision'],'state':'RUNNING'})
    def run_once():
        current=api.request('GET','/processors/'+gid)
        api.request('PUT','/processors/'+gid+'/run-status',{'revision':current['revision'],'state':'RUN_ONCE'})
    def queued():
        return int(api.request('GET','/connections/'+flow['connections']['delivered'])['status']['aggregateSnapshot']['flowFilesQueued'])
    run_once()
    deadline=time.monotonic()+180
    while queued()<1:
        if time.monotonic()>deadline: raise RuntimeError('NiFi delivery/receipt polling timed out')
        time.sleep(2)
    # Replay the same persisted source identity. No second execution is allowed.
    run_once()
    deadline=time.monotonic()+60
    while queued()<2:
        if time.monotonic()>deadline: raise RuntimeError('NiFi receipt replay timed out')
        time.sleep(1)
    with urllib.request.urlopen(ready['origin']+'/fixture/evidence',timeout=5) as response:
        evidence=json.load(response)
    assert evidence['postAttempts']>=3 and evidence['reads']>=1 and evidence['workerCalls']==1 and evidence['receipts']==1,evidence
    print('PASS NiFi 2.13 actual InvokeHTTP, sensitive credential, 503 retry, receipt polling and duplicate replay: one private job')
finally:
    if node is not None:
        node.terminate()
        try:node.wait(timeout=15)
        except subprocess.TimeoutExpired:node.kill();node.wait()
    subprocess.run(['docker','rm','-f',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    shutil.rmtree(root)
