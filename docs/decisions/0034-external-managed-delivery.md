# ADR-0034: External managed delivery

- Status: Accepted
- Requirement: REQ-F47

## Context

Organisations with NiFi or another orchestrator need clinical mapping without maintaining a second independent destination retry/update implementation. Existing private channels already bind confirmed mappings, exact models, patient requirements, validation and destination receipts.

## Decision

Expose a dedicated versioned raw-byte intake and metadata receipt API in the existing Node transport boundary. Use dedicated private API sources, not arbitrary folder paths. Human administrator/approver review delegates one owner/channel/revision through a bounded expiring credential; its digest and history are retained. No human decision is impersonated by API execution. The existing deterministic C# worker owns mapping and clinical delivery.

Synchronously persist the private source/job snapshot before committing input identity and submission receipt together in the inbox SQLite transaction. Exact key/bytes replay returns its receipt; same-channel byte identity reuses the input job. Changed key content/assignment conflicts. Managed sources are dispatched from the durable inbox and never scanned, preventing orphan admission after an unacknowledged crash. Receipt states distinguish acceptance, held dependencies, successful receipts, no output, partial failure and protected review. Never return clinical values or grant API clients recovery authority.

Provide a stopped NiFi 2.13 standard-processor reference group via an HTTPS REST installer. Use sensitive parameters, fixed origin/channel paths, stable event attributes, explicit 429 routing, bounded transport/poll retries and retained review outputs. An actual digest-pinned disposable NiFi fixture verifies transport separately from existing packaged C# clinical-delivery tests.

## Consequences

Standalone channels remain available. External orchestrators acquire data and retain correlation; this platform is the sole clinical delivery owner. Generic MCP and model context never carry live patient bytes. Source database connections remain strictly read-only. There is no new per-record model-provider cost.

This uses the existing single active service/private disk boundary, not distributed HA intake. No automatic receipt eviction or blind uncertain-write replay is allowed. Restart requires explicit channel recovery/start. Credential revocation stops API access but accepted work continues unless the channel is paused. Organisation grants require explicit revocation/expiry, not live per-request IdP introspection. Transform-only delegation of destination writes is deferred.
