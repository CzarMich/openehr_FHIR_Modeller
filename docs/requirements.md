# Requirements — openEHR Modelling Assistant

> Part of the [Specification-Driven Development docs](README.md). Each requirement
> has a stable ID (`REQ-F#` functional, `REQ-N#` non-functional). IDs are
> referenced by [architecture.md](architecture.md), the
> [decision records](decisions/), and the [traceability matrix](traceability.md).
> When behaviour changes, update the requirement here **first**, then the design,
> code, and tests that cite it.

## Purpose

The openEHR Modelling Assistant exposes openEHR domain knowledge — archetypes,
templates, guides, examples, terminology, and Reference/Archetype Model type
specifications — to AI agents over the [Model Context Protocol](https://modelcontextprotocol.io).
It is a *knowledge and authoring-assistance* server: it helps agents discover,
explain, design, and review openEHR artefacts. It is **not** a clinical data
repository. Clinical processing data is held separately in private operational storage and never exposed through general modelling MCP.

## Functional requirements

| ID | Requirement | Primary capability surface |
|----|-------------|----------------------------|
| **REQ-F1** | Search and retrieve archetypes and templates from the openEHR Clinical Knowledge Manager (CKM), with relevance scoring and result sizing. | Tools `ckm_archetype_search`, `ckm_archetype_get`, `ckm_template_search`, `ckm_template_get` |
| **REQ-F2** | Discover and retrieve implementation guides by category, and look up ADL constraint idioms. | Tools `guide_search`, `guide_get`, `guide_adl_idiom_lookup`; resource `openehr://guides/{category}/{name}` |
| **REQ-F3** | Discover and retrieve curated worked examples (AQL, FLAT, STRUCTURED payloads, gold-standard ADL archetypes). | Tools `examples_search`, `examples_get`; resource `openehr://examples/{kind}/{name}` |
| **REQ-F4** | Resolve openEHR terminology IDs, codes, and rubrics. | Tool `terminology_resolve`; resource `openehr://terminology` |
| **REQ-F5** | Look up Reference Model, Archetype Model, and BASE type specifications, including per-class attribute/function/invariant detail (BMM-backed). | Tools `type_specification_search`, `type_specification_get`; resource `openehr://spec/type/{component}/{name}` |
| **REQ-F6** | Provide guided MCP prompts for explaining, designing/reviewing, and exploring openEHR artefacts (archetypes, templates, AQL, simplified formats, terminology, type specs), plus ADL syntax fixing and translation. | `src/Prompts/*` (14 prompts) |
| **REQ-F7** | Expose retrievable resources for guides, examples, type specifications, and terminology via stable `openehr://` URIs. | `src/Resources/*` |
| **REQ-F8** | Offer argument auto-completion for guide names, example names, and specification components. | `src/CompletionProviders/*` |
| **REQ-F9** | Serve over two transports: `streamable-http` (default) and `stdio` (CLI/desktop clients). | `dotnet/Modeller.Mcp/ApplicationHost.cs`, `Helpers/CliOptions` |
| **REQ-F10** | Publish always-on server instructions encoding global tool-usage policy (Guide-First, Spec-Lookup-First, Digest-First, Examples-First). | `resources/server-instructions.md` |

## Non-functional requirements

| ID | Requirement | Rationale |
|----|-------------|-----------|
| **REQ-N1** | All openEHR-standard content must be grounded in authoritative sources (`specifications.openehr.org`, CKM, BMM); never invented from model memory. | Correctness of clinical/standards content is the product's core value. → [ADR-0005](decisions/0005-spec-aligned-content-retrieval.md) |
| **REQ-N2** | Every application class has a mirrored `*Test`; external HTTP (CKM) is mocked, never called live in tests. | Deterministic, offline-capable test suite. → [ADR-0002](decisions/0002-single-ckmclient-http-boundary.md) |
| **REQ-N3** | Code follows the current C# and browser formatter/compiler checks before merge. | Maintainability and reviewability. |
| **REQ-N4** | MCP capability discovery is cached at startup to keep server boot fast. | Responsiveness under repeated client connections. → [ADR-0001](decisions/0001-attribute-driven-discovery.md) |
| **REQ-N5** | The runtime is Docker-only and reproducible; no host C# toolchain is assumed. | Consistent environment across maintainers (WSL2 on Windows). → [ADR-0004](decisions/0004-docker-only-runtime.md) |
| **REQ-N6** | Run the official MCP conformance suite against its explicit expected-failure baseline and separately verify the actual product tools over HTTP. | Interoperability with arbitrary MCP clients. |
| **REQ-N7** | Guide and prompt content is concise and scannable, optimised for AI context economy. | Content is consumed by agents under token budgets. → [ADR-0003](decisions/0003-prompt-policy-split.md) |
| **REQ-N8** | The requirement↔code↔test↔decision traceability map is machine-validated in CI; a missing artefact, dangling path, or index/map disagreement fails the build. | Keeps the SDD chain from silently rotting. → [ADR-0006](decisions/0006-machine-checked-traceability.md) |
| **REQ-N9** | Every published MCP tool schema is validated in CI: closed input schemas (`additionalProperties: false`, nullable optional enums, numbers bounded so out-of-range values are rejected rather than clamped), search results returned in a `{items, total}` envelope that is itself closed and `required`, and output payloads conforming to their declared `outputSchema`. Authoring recipe: [conventions.md](conventions.md#mcp-capabilities-authoring). | SDK 0.9 validates tool input and structured output; CI independently verifies each contract before deployment. |
| **REQ-N10** | `docs/install.md` documents independent deployment of this fork and keeps all relative links resolvable. | The product does not require the upstream hosted service; ADR-0008 supersedes its installation contract. |

## Current extension boundaries

Native ADL 2/OPT 2 compilation and AQL syntax parsing are available through the optional engine. Exact-template structural AQL validation and read-only CDR execution are available in the dedicated workspace. Complete legacy OET/AOM coverage, full project/team RBAC and a visual editor remain separate work. See CAPABILITIES.md for exact scope. No model SDK or client plugin is required.

## Modelling platform requirements

| ID | Requirement | Implementation |
|---|---|---|
| **REQ-F11** | Configurable branding and named CKM sources. | landed; exact boundaries in CAPABILITIES.md |
| **REQ-F12** | Provider-neutral persistent projects, artifacts and revisions. | landed; exact boundaries in CAPABILITIES.md |
| **REQ-F13** | Draft OET generation, bounded validation and structural diff. | partial; exact boundaries in CAPABILITIES.md |
| **REQ-F14** | Optional local/FHIR terminology, canonical discovery, review-only translation, independent versions, explicit bindings and provenance. | partial; exact boundaries in CAPABILITIES.md |
| **REQ-F15** | Authenticated browser chat with MFA-gated native signup after owner setup, immutable owner-controlled shared-connection grants, five-attempt native sign-in lockout and email-free code/admin recovery, personal or explicitly authorised shared Claude/Codex/Copilot Studio connections, grounded tool calls, private conversation history grouped into user-managed chat projects, streaming and activity indicators, clickable single/multiple decision options, explicit confirmation of model writes and a built-in user guide available before sign-in. | landed; exact boundaries in CAPABILITIES.md |
| **REQ-N11** | Authenticated bounded transport and redacted failures. | landed; exact boundaries in CAPABILITIES.md |
| **REQ-N12** | Client-neutral deployment and truthful capability documentation. | landed; exact boundaries in CAPABILITIES.md |

| **REQ-F16** | Persist exact-revision governance and immutable audit events; permit clinical approval only through an independent authenticated human session after qualified validation, never through an AI/MCP caller. | `Application/ModelGovernance`, `Domain/Governance`, `Rest/ReviewApi`, browser review workspace |

## Queryable project requirements

| ID | Requirement | Primary capability surface |
|---|---|---|
| **REQ-F17** | Persist typed requirements, decisions and exact model/evidence links; answer element rationale and requirement coverage deterministically, with stale/missing/unexecuted evidence and declared clinical satisfaction kept distinct. | `model_traceability_*`, shared application/domain services and repository/audit contracts |

| **REQ-F18** | Separate deterministic document validation stages and formal QA findings; connect exact repository revisions to recorded provenance, requirements and authentic validation/review evidence without inferring release qualification. | `model_validate`, `model_qa`, `model_project_qa` and shared services |

| **REQ-F19** | Support source-bound CKM service authentication and bounded federated discovery with explicit source/version provenance, failures, result-window limits and no credential disclosure or source substitution. | `ckm_federated_search`, `CkmClient`, shared knowledge port/application service |

| **REQ-F20** | Negotiate supported MCP revisions, advertise only delivered capabilities and continuously verify actual HTTP/stdio discovery, prompts, resources, completion, errors and security boundaries. | MCP adapter and isolated product/official acceptance |

| **REQ-N13** | Support PostgreSQL governance with atomic, hash-preserving migration and optional bounded, tenant/revision-scoped model caching that cannot override authorization or audit authority. | AuditStore, immutable model reads and real service acceptance |

| **REQ-F21** | Compile validated ADL 2 templates into OPT 2 ADL and supported OET/ADL 1.4 into OPT 1.4 XML with explicit hash-pinned dependencies, revalidate serialized output, inspect native paths and parse AQL; atomically persist native builds and revision/compiler evidence without clinical approval. | Native engine port, private engine sidecar, MCP and project build service |

| **REQ-F22** | Preserve exact externally supplied original bytes, distinguish source declarations and format detection from conformance, record protected idempotent import provenance, reject original mutation and prevent imports from implying clinical approval. | `model_import_inspect`, `model_artifact_import`, `model_artifact_provenance`, original repository port and browser source download |

| **REQ-F23** | Provide profile-private CKMs without duplicating enterprise sources, personal GitHub/GitLab artifact destinations with persistent profile/project folder defaults, separate folders for every supported artefact type, default stable-path artefact versioning with hash detection, repository-first designer sources for template authoring and deliberate CKM upgrades, current/history/exact-version references, unchanged-save reuse and confirmed revision-conditional saves with exact archetype dependency packages for templates and previewed moves of a chat’s saved artefacts into its project folder, bounded source-file extraction and PNG/JPG interpretation with composer attachment previews for modelling, private recoverable draft/evidence checkpoints and resumable browser progress across interruptions without replaying unconfirmed writes, activity-based session continuity, and revocable read-only chat snapshots for authenticated workspace users. | Browser personal connections, attachment tools and snapshot sharing; limits in [browser chat](BROWSER_CHAT.md) |

| **REQ-F24** | Provide a separate AQL workspace with native syntax and exact-template path validation, model-derived queries, automatic revision-pinned template dependency loading, exact-path completion and assistant query drafting directly into the query editor from loaded artefacts, bounded encrypted revision-aware archetype caching, profile-private encrypted CDR connections, standard read-only Query API execution, cancellation, bounded results, user-and-environment-scoped saved queries/history and remote template inspection while prohibiting AI query execution, result access and reads of potentially identifying query-library contents; results are not persisted. | [CDR workspace](CDR_WORKSPACE.md), provider-neutral CDR adapter and controlled MCP tools |

## FHIR modelling extension

| ID | Requirement | Implementation |
|---|---|---|
| **REQ-F26** | Provide an isolated FHIR provider with installed R4/R4B/R5 authoring processors, extensible exact-release inspection, reviewed external IG/definition imports, connected definition retrieval and pinned source hashes, with exact package dependencies, authoritative reuse discovery, typed FSH generation, real SUSHI/validator evidence, FHIRPath, semantic comparison, synthetic examples and versioned cross-standard mapping proposals. Preserve openEHR behaviour and separate clinical approval from computation. | `FhirModelling`, `FhirTools`, private `fhir/` service; Dev verification described in FHIR_DEV.md |
| **REQ-F27** | Prepare locally validated conformance artefacts and connect to the existing IG platform using its actual authenticated API and exact-commit Git import contract. Git is engineering source; the existing IG platform alone owns publication/distribution. Preserve actor, source, revision, digest, tool and validation evidence; never expose connection credentials as model configuration. | `FhirConnections`, private ledger, browser Git adapter; production promotion requires explicit user direction |

The source task is retained in [the implementation plan](plans/fhir-modelling/README.md).
Authoritative clinical choices cannot be inferred from tool success. Runtime
patient reads are outside the MCP boundary. FHIR workspace access follows the
configured MCP principal/project permissions; a shared service credential creates
a shared workspace, not per-browser-user isolation.

| **REQ-F25** | Execute browser AI tasks with configurable context budgets, selective tool/source retrieval, bounded session affinity and independent-review isolation; persist project task handoffs, exact drafts, dependency packages and usage/evidence outside chat history while preserving repository/decision authority, identity boundaries and revision-conditional writes. | [Task execution](TASK_EXECUTION.md), browser task orchestrator and provider adapters |

| **REQ-F28** | Inspect bounded synthetic CSV/custom JSON, retrieve pinned mapping templates/profiles and protected approval status, and execute explicit deterministic independent source-to-FHIR, source-to-openEHR, openEHR-to-FHIR and FHIR-to-openEHR previews with provenance, missingness, stale-input rejection and information-loss findings. Require model inputs for reuse as well as authoring; keep operational processing and conformance claims outside previews. | `fhir_dataset`, `fhir_mapping context/preview`; [scope and backlog](SOURCE_MODELLING.md) |

| **REQ-F29** | Migrate to C#/.NET in independently verified slices while preserving existing MCP contracts, model provenance, approval boundaries, storage and clinical engines. The first slice provides authenticated read-only guide retrieval and resources with exact content parity; no production replacement until complete migration gates pass. | `dotnet/`; [migration plan](DOTNET_MIGRATION.md) |

- **REQ-F30** — Record protected human confirmation of the exact openEHR and FHIR models selected for mapping; supply their content, origins and pins; reject agent decisions, stale inputs, cross-project/tenant access and replay. Selection confirmation is separate from clinical approval/publication.
- **REQ-F31** — Private operational processing must validate pinned models/records, export results and push FHIR to an operator-configured authorised destination with explicit write policy, idempotency, retry/cancellation, quarantine and reconciled delivery evidence. Do not expose clinical values to MCP, logs or model repositories.

- **REQ-F32** — Integration-engine mode binds an authorised source, a confirmed immutable mapping version, validation policy and destination to a channel. Persist assignments, checkpoints and audit; support start/pause/cancel, bounded consumption, retries, reconciliation and quarantine without per-record LLM interpretation. Do not silently upgrade a channel mapping.
- **REQ-F33** — Support explicit direct source-to-FHIR mapping against supplied exact StructureDefinitions, release and dependencies, independently of source-to-openEHR, openEHR-to-FHIR and FHIR-to-openEHR mappings. Validate actual outputs and require protected human confirmation of executable rules/models.
- **REQ-F34** — Preserve user narrative, declared facts and inferred proposals in versioned requirements/rules, with interpretation, paths, assumptions, preconditions, synthetic examples and unresolved questions. Changed guidance yields a reviewed new mapping version; unresolved or contradictory executable rules must not run.

## Discovery, collaboration and governed reuse

- **REQ-F35** — Explicit read-only source discovery jobs, database/platform selection and per-installation qualification. Keep metadata-only MCP discovery separate from protected private extraction, source credentials and patient records.
- **REQ-F36** — Human-managed channel groups, teams and separate view/monitor grants. View/monitor sharing only; no shared edit, operate, clinical approval or patient-result access.
- **REQ-F37** — Deterministic mapping reuse and human-confirmed project learning. Exact-context lookup makes no provider call; current authorisation and confirmation are rechecked. Corrections require a new version and human confirmation.
- **REQ-F38** — Routine post-install configuration through protected browser controls. Existing personal/account/group controls are delivered; general source, terminology and destination profile forms remain pending.
- **REQ-F39** — Share visual tokens and consistent control, navigation and focus styles across modelling, FHIR, AQL and integration views. Provide an application workbench with functional top menus, left navigation, independent scroll regions, keyboard/pointer-resizable and collapsible context/navigation panes, browser-persisted light/dark themes and compact responsive controls. Preserve one visible integration panel and form state, prevent whole-page/pane overflow and version/cache/compress public assets without caching private responses or changing protected confirmation or data-access boundaries. Let the optional guide move by pointer or keyboard, remember its local position and remain inside the viewport with an accessible reset control.


## HL7 ingestion, dependencies and protected patient identity

- **REQ-F40** — Read HL7 v2 messages and HL7 v3/CDA documents through private integration channels with versioned interface profiles, bounded parsing, preserved originals, structural and profile validation, declared transport/acknowledgement behaviour and explicit unsupported constructs. Generic XML parsing is not HL7 conformance. Publish the tested versions and implementation-guide scope; do not claim unqualified universal vendor support.
- **REQ-F41** — Persist out-of-order inputs and dependency state. Require a verified patient identity before clinical processing; hold Encounters for required Patients and Observations for required Encounters. Use scoped exact assigning-authority identifiers and verified destination evidence, never guessed identities or fabricated placeholder patients. Preserve held inputs across restart, deduplicate safely, retain expired items for review and reconcile uncertain writes before retry.
- **REQ-F42** — Let an authorised user choose logical, literal or resolve-to-literal FHIR references per relationship in a confirmed mapping. Respect the supplied target profiles and destination contract. Missing or ambiguous required identities stay on hold. Logical identifiers do not imply that a destination resource exists or will be resolved automatically.
- **REQ-F43** — Offer a protected destination pseudonymisation toggle bound to the reviewed channel configuration. Keep the patient prerequisite mandatory in both modes, retain stable scoped pseudonyms across records/restart and protect the original-identity crosswalk. Pseudonym destinations receive the approved pseudonym identifier, with direct-identifier filtering applied according to the approved output policy. Unknown, conflicting or merged identities require controlled resolution. A changed privacy policy cannot silently alter in-flight processing or repeat an uncertain write.
- **REQ-F44** — Support explicit four independent source-to-openEHR, source-to-FHIR, openEHR-to-FHIR and FHIR-to-openEHR routes. Require the exact applicable input/output templates and profiles, protected human confirmation and real output validation. OpenEHR-only output does not require an unrelated FHIR model and is not sent to a FHIR endpoint.



- **REQ-F45** — Provide explicitly selected native/ODBC database and vendor/API adapters, encrypted UI-managed profiles, bounded metadata discovery, human-confirmed immutable source read plans, verified read-only/TLS controls and atomic private intake for mapping channels. Cover SQL Server, Oracle, PostgreSQL, MySQL, MariaDB, SAP HANA, Epic Clarity on both engines, Epic FHIR, SAP BW and approved clinical APIs. Preserve exact cursor values, original API evidence, source semantics and configuration/runtime/schema pins; fail closed on incomplete windows or unqualified installation dependencies.

Account access under REQ-F23 presents Administrator and User types, requires administrator-controlled promotion, verifies signed organisation role claims and keeps native and organisation identities distinct. Public organisation registration is restricted by a server-side registration-only domain policy; administrator provisioning and existing users are independent of that registration policy. See [Keycloak setup](KEYCLOAK_SETUP.md).

## Durable standards-aware integration

| ID | Requirement | Primary capability surface |
|---|---|---|
| **REQ-F46** | Persist accepted input identities and snapshots without fixed-count dedup eviction; support exact Kafka checkpoints acknowledged after durable intake, reviewed append-only polling, strict FIFO/dependency-aware/bounded concurrent channels, managed-heap/queue limits, bounded retries, restart recovery and privacy-preserving monitoring. Keep clinical source databases strictly read-only. Reuse exact-context mapping results without caching approval. Deliver openEHR compositions through verified patient EHRs, parameterised identity lookup, qualified stable UUID creation and authorised If-Match updates; retain uncertain writes for human reconciliation. | `chat/src/channel-inbox.mjs`, `chat/src/kafka-sources.mjs`, `dotnet/Modeller.Kafka`, `dotnet/Modeller.Core/OpenEhrDelivery.cs`, `dotnet/Modeller.Operational/DestinationWriteLease.cs`; [operations](INTEGRATION_ENGINE.md), [ADR-0033](decisions/0033-durable-clinical-integration.md) |

- **REQ-F47** — Let an external orchestrator submit bounded raw source bytes to a dedicated reviewed managed-delivery channel using a scoped, expiring, revocable credential. Persist input identity/snapshot and a metadata receipt before acknowledgement; conflict on changed event content, retain exact-context replay across restart and expose explicit queued/held/delivered/failed/review outcomes. Reuse the existing confirmed mapping, patient prerequisites, validation, destination write fences and recovery. Provide protected UI delegation, an HTTP contract and a verified NiFi reference flow; keep source databases strictly read-only and clinical values outside model context.
