# Managed delivery for NiFi and external orchestrators

openEHR Modeller can operate as the clinical mapping and delivery service behind an existing integration platform. The external orchestrator acquires source records and submits them to a reviewed channel. Modeller applies the confirmed rules, checks patient/dependency prerequisites, validates output, performs authorised FHIR or openEHR HTTP delivery and retains the outcome. No model-provider call is needed for each record.

```mermaid
sequenceDiagram
    participant N as NiFi / orchestrator
    participant M as Managed intake
    participant C as Private channel worker
    participant D as FHIR server / openEHR CDR
    N->>M: POST source bytes + stable Idempotency-Key
    M->>M: Persist snapshot, input identity and receipt
    M-->>N: 202 Accepted + submissionId / statusUrl
    M->>C: Dispatch reviewed channel assignment
    C->>C: Confirm models, dependencies, mapping and validation
    C->>D: Authorised conditional clinical delivery
    D-->>C: Destination outcome
    C->>C: Persist destination evidence / hold uncertain writes
    N->>M: GET submission receipt
    M-->>N: DELIVERED, HELD, FAILED or REQUIRES_REVIEW
```

**One delivery owner:** NiFi submits inputs and polls receipts. Modeller owns the destination credentials, writes, retries and reconciliation. Do not also configure NiFi to post these mapped resources to the destination. Transform-only delegation of destination writes is a separate future contract, not this interface.

Clinical/source databases are strictly **READ ONLY**, without an override, including when NiFi is used to acquire data. Use source accounts with database-enforced read-only privileges. Delivery uses separately authorised HTTPS FHIR/openEHR APIs; it never writes through a clinical database connection.

## Configure in the UI

1. In Integration, select a project. Supply the actual source contract and exact applicable FHIR StructureDefinitions/openEHR templates. Ask the modelling agent to draft the mapping from your narrative constraints and safe examples. Review and confirm its exact version and models. Neither the API client nor the agent can approve these decisions.
2. Configure an authorised clinical destination and patient identity/reference/privacy policies through the existing protected controls. Qualify the actual FHIR server/CDR contract before using real clinical data. A verified Patient identity is mandatory; openEHR delivery requires a verified existing patient EHR.
3. In **Private source**, choose the format and stable identity domain. In **Run & channels → NiFi and external orchestrators: managed delivery**, enter a source name and select **Create managed API source**. This creates a private intake source, without uploading a clinical sample. Use a separately uploaded safe sample for discovery/inspection when authoring the source contract.
4. Assign that API source to exactly one channel with **Validate and deliver to clinical destination**, the confirmed mapping and the intended destination. Review and confirm the channel. Choose FIFO, dependency-aware sequential or bounded concurrent processing. Start the channel in **Jobs & monitoring**.
5. Refresh jobs/channels if necessary. Select the delivery channel in the managed-access section. Choose a 7-, 30- or 90-day credential lifetime, review the scope and confirm. Copy the displayed credential directly into the orchestrator's sensitive credential store, then clear its display. It is shown only once and is not saved in browser storage.
6. Submit a synthetic acceptance record and poll its receipt. Check both Modeller's private report and the actual destination before qualifying the installation.

Credential creation/replacement and revocation require fresh, authenticated human administrator/approver authority for that project. A credential permits submissions and receipt reads for one owner's exact channel revision. It cannot browse projects, read patient results, edit mappings, approve models, resolve identities, start channels or administer accounts. It is independent of browser sessions. Rotation invalidates the previous credential immediately. Expiration, revocation or disabled native-owner authority denies further API access. Organisation service credentials remain explicit delegations until expiration/revocation; there is no live per-request Keycloak role introspection.

A changed channel assignment requires renewed access. Previously accepted work retains its original job and evidence; use the existing protected reconciliation workflow for blocked assignments. New credentials on the same channel can read its historical receipts. Revoking a credential prevents new API access; **it does not cancel already accepted work**. Pause the channel if processing must stop.

## HTTP contract

The [OpenAPI contract](../examples/managed-delivery.openapi.json) describes the two service endpoints. All responses use `Cache-Control: no-store`. Use HTTPS through the existing public edge. Browser cookies and generic MCP keys do not authorise this API.

### Submit source bytes

```http
POST /chat/api/managed/v1/channels/{channelId}/submissions
Authorization: Bearer <one-time managed credential>
Content-Type: application/octet-stream
Idempotency-Key: <stable opaque source event identity>

<original source bytes in the channel's configured format>
```

The body is raw bytes, not a JSON wrapper or base64. The configured source format can be CSV, JSON, FHIR JSON, openEHR JSON, XML, XLSX, HL7 v2 ER7/XML, or supported HL7 v3/CDA XML. This does not expand the existing [HL7 support scope](HL7_AND_IDENTITY.md). Empty bodies are rejected; the limit is 16 MiB. The caller cannot change the format, mapping, destination, owner or identity domain in a submission.

The key must be 1–160 printable non-space ASCII characters. Derive it from a stable source event identity, such as a hash of source-system/topic/partition/offset or file identity and record version. Avoid patient identifiers in keys and NiFi attributes. Generate/persist it before the first submission; never generate a fresh key on retry. Identical bytes under another key on the same channel also share one durable input/job. Intentionally processing changed meaning requires a new reviewed assignment, not bypassing receipts.

A first accepted request returns `202`, a `Location` header and a receipt. A repeat of the same key and bytes returns `200` with `replayed: true`, preserving the original submission. Changed bytes or a conflicting channel revision under the same key return `409`. A receipt is acknowledged only after the source snapshot, job request and durable input/receipt transaction are saved. A crash before acknowledgement can leave private orphan files; these API sources are never scanned by file polling. Retrying the exact request safely completes/reuses admission.

```json
{
  "submissionId": "<opaque 64-character identifier>",
  "status": "ACCEPTED",
  "terminal": false,
  "deliveryConfirmed": false,
  "channelId": "<channel identifier>",
  "channelRevision": 1,
  "channelStatus": "RUNNING",
  "jobId": "<private job identifier>",
  "mappingSubject": "<confirmed mapping identifier>",
  "mappingSha256": "<mapping digest>",
  "sourceSha256": "<source digest>",
  "destinationId": "<authorised destination profile>",
  "received": 1795996800000,
  "statusUrl": "https://your-installation/chat/api/managed/v1/channels/<channel>/submissions/<submission>",
  "counts": {},
  "recovery": null,
  "replayed": false
}
```

HTTP acceptance is not clinical approval, validation success or destination delivery. Keep the receipt identity in the external orchestrator until its outcome is resolved. A malformed source may be durably accepted and subsequently rejected during parsing/validation.

### Poll an outcome

```http
GET /chat/api/managed/v1/channels/{channelId}/submissions/{submissionId}
Authorization: Bearer <managed credential>
```

Use a fixed configured Modeller origin and the returned opaque identifiers. Do not follow arbitrary URLs from untrusted input. Poll no faster than every five seconds; use a longer interval for held dependencies. A completed submission's `statusUrl` never changes.

| Status | Meaning and caller action |
|---|---|
| `ACCEPTED` | Durably queued; wait and poll. Inspect `channelStatus` if paused/interrupted. |
| `PROCESSING` | The private worker owns this input; poll. |
| `HELD` | Patient, Encounter or another required dependency is unresolved. Retain the receipt and poll; supply prerequisites through the reviewed workflow. FIFO may block later inputs. |
| `DELIVERED` | Worker and intake completion are persisted with successful destination receipts. Counters distinguish new writes, existing resources and superseded older versions. No fresh write is implied for every input. |
| `COMPLETED_NO_OUTPUT` | Completed without a destination resource receipt. Do not record this as successful delivery of a resource; inspect the private report if output was expected. |
| `FAILED` | Rejected/quarantined or partially failed input. Successful outputs may already exist. Inspect the protected job report and correct/review the cause; do not blindly replay with a new key. |
| `REQUIRES_REVIEW` | Interrupted, blocked, cancelled or uncertain processing requires the protected recovery workflow. Destination reconciliation may be mandatory before another write. |

`terminal` is true for `DELIVERED`, `COMPLETED_NO_OUTPUT` and `FAILED`. It means stop automatic polling, not that a rejected job can never be corrected. `deliveryConfirmed` is true only for `DELIVERED`. The API returns allowlisted aggregate counts, configured profile identifiers and digests, never source values, destination payloads, raw patient identifiers, tokens or detailed errors. Detailed clinical/destination evidence remains in the protected private job report.

| HTTP result | Action |
|---|---|
| `200` / `202` | Persist the receipt; poll or handle its explicit outcome. |
| `400`, `413`, `415` | Correct the request/size/format. Do not retry unchanged indefinitely. Storage limits also use `413`; contact the operator. |
| `401`, `403` | Stop and review credentials, authority or delivery policy. |
| `404` | Check the configured channel/submission and access scope. |
| `409` | Conflicting event content/assignment. Operator review, never a new random key. |
| `429`, `503` | Bounded retry of the identical key and bytes; respect `Retry-After` (normally 15 seconds for unavailable/busy intake), apply backoff and retain the input. A stopped/interrupted channel requires a human start/recovery. |
| Timeout/disconnect/`5xx` | Outcome of intake may be unknown. Retry the same key and bytes; never assume it was rejected. After acceptance, poll the existing receipt rather than resubmitting. |

## NiFi reference flow

The [flow installer](../examples/nifi/create-managed-flow.py) uses standard NiFi **2.13.0** processors and creates a **stopped**, isolated process group through NiFi's authenticated HTTPS REST API. It adds a dedicated sensitive parameter context for the channel credential. It never starts or modifies an existing flow. Run it from an administrator workstation with Python 3; no third-party Python packages are needed:

```sh
python3 examples/nifi/create-managed-flow.py \
  --nifi https://your-nifi-host \
  --modeller https://your-modeller-host \
  --channel YOUR_CHANNEL_ID
```

Enter the NiFi administrator API token and managed credential at the hidden prompts, not as command-line arguments. Use `--ca-file` for an approved private CA bundle. TLS verification stays enabled. If Modeller uses a private CA, configure an approved NiFi SSL Context Service on both InvokeHTTP processors before starting; `--ca-file` configures the installer-to-NiFi connection only. Review the created group's validation before starting it; if configuration fails, inspect the stopped group rather than blindly creating repeated groups. The installer and disposable fixture are not included in production application images.

Connect acquisition to **Source payloads** with the original bytes as FlowFile content and a stable opaque `modeller.event` attribute. Configure acquisition read-only and retain/commit its source checkpoint according to the source contract after durable intake. The flow's `InvokeHTTP` submission forwards only configured headers, with `Authorization` marked sensitive. On acceptance, NiFi retains the metadata receipt for polling; the original clinical bytes remain in Modeller's private intake and NiFi's repositories according to their configured retention.

The flow routes final receipts to **Delivered receipts**, **Completed without output**, **Rejected receipts** or **Operator review**. Wire and monitor all output ports before starting. `ACCEPTED`, `PROCESSING` and `HELD` use bounded delayed polling. Submission and poll transport errors have separate bounded retries; HTTP `429` is explicitly routed to retry even though NiFi classifies `4xx` separately. Other `4xx` responses go to operator review. Defaults are 30-second penalisation, 20 transport retries and 2,880 receipt retries (roughly 24 hours before overhead). Exhaustion retains the FlowFile for operator review; it never authorises resubmission under a different key or abandons the platform's accepted work. Adjust delay and limits after installation qualification, preserving bounded retries and monitoring.

The recipe configures connection backpressure (100 objects/64 MB) and no FlowFile expiry. Protect NiFi's content/provenance repositories and access policies as clinical-data infrastructure. Do not add patient-valued attributes, log source content, use broad automatic header forwarding or send patient payloads to model providers. NiFi must not perform destination posting for this flow.

NiFi processor details are grounded in the official [InvokeHTTP](https://nifi.apache.org/components/org.apache.nifi.processors.standard.InvokeHTTP/) and [user guide](https://nifi.apache.org/nifi-docs/user-guide.html). Installation acceptance must use the exact installed version and TLS/destination/source contracts; a disposable processor test does not qualify a hospital deployment.

## Operations, limits and recovery

- One active browser/processing service owns the local SQLite inbox and private disk. This is not a distributed ingress/HA queue. Keep the existing single-owner deployment; do not independently scale processing replicas against this storage.
- API intake has at most two simultaneous body readers, one per credential, a 16 MiB body limit and existing per-channel queued-input bounds. Global private compute remains at most two workers. Queue order and FIFO semantics come from the same channel engine used by standalone operation.
- Existing private workspace quota is 512 MiB per owner; intake stores both source and pinned job bytes. Inbox/WAL storage is capped at 256 MiB, with additional limits of 100,000 managed receipts and 10,000 credential-history entries per owner. These are bounded installation safeguards, not a throughput/SLA claim. Reaching a limit fails closed; there is no automatic receipt eviction that would permit duplicates.
- Include the inbox database, its consistent SQLite backup, private source/job files, model/approval storage and original encryption/signing keys in the existing backup plan. An inconsistent file-only copy is not a verified backup. Never delete receipts or reset offsets to make a blocked queue look empty.
- Restart preserves accepted inputs and receipt/grant identities but interrupts channels. An authorised human reviews and starts the channel. Pending receipts expose the channel state while the external orchestrator retains its correlation. Uncertain destination writes remain fenced until reviewed, including after API/NiFi restarts.
- FHIR delivery retains the implemented conditional-create scope. openEHR delivery retains parameterised business-ID lookup, qualified stable composition IDs and reviewed version-conditional updates. See [delivery policies and limitations](INTEGRATION_ENGINE.md). Neither transport retries nor this API promise universal exactly-once delivery.

Functional acceptance combines the actual HTTP/private inbox tests, credential/UI checks, existing packaged mapping/clinical delivery tests and a disposable pinned NiFi processor fixture. Hospital data, real-volume qualification, backup/restore acceptance and the separately deferred security/attack tests remain outside that synthetic evidence.
