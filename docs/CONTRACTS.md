# GUI and engine transport contract

## Per-turn file changes (WIVYN-43)

Transcript items add strict `changes` records with `seq`, `requestId`, `live`, `files: [{path, diff}]`, `incomplete`, and optional `coverage: {scope: "project" | "tools", skipped}`. Heartwood emits them for settled answered, failed, and cancelled turns. File rows open saved diffs through the existing TraceDiff. Coverage counts skipped file versions, not unique paths. Legacy items without coverage remain readable.

Before the first model request of each turn, Heartwood commits a typed native Pi Durable `wivyn.turn-changes` document. For a selected Git directory it snapshots current tracked and nonignored untracked file contents under that directory. It compares the settled filesystem against that baseline, never HEAD or the index. Existing dirty content is the before version. Shell and unknown Vine mutations inside this scope are included. Renames appear as deletion and addition. Repeated writes collapse to the observed net change. Net-zero changes disappear. Git inspection does not write the index.

Only ordinary visible text paths qualify. Hidden components, ignored files, sensitive filename patterns, symlinks, multiply linked files, binary content, and unreadable files are excluded. Each snapshot allows 2,000 files and 1,048,576 text characters. Each version allows 16,384 characters and 65,536 bytes, with fatal UTF-8 decoding. Git enumeration allows 1,048,576 output bytes and two seconds per command. Skips or enumeration failures mark incomplete coverage. Snapshots retain at most 2,000 ignored path identities without reading their contents. Ignore and unignore transitions omit that path and mark coverage incomplete, including tracked files matched by ignore rules. Disappeared baseline paths require a current Git eligibility check and filesystem absence before deletion. Legacy baselines without exclusion metadata conservatively omit new paths. Unknown versions never become false additions or deletions. Output allows 200 paths of 4,096 characters and 65,536 diff characters. Whole diffs exceeding the budget are omitted. Diffs replace the changed span between a common prefix and suffix.

Without a selected Git project, Heartwood never recursively scans the home or a non-Git directory. Tendril persists bounded before-version intent before a known native write or edit mutates the filesystem. Settlement rereads those exact paths even when cancellation or unsafe recovery loses the tool result. Unknown Vine tools and shell calls mark this scope incomplete, including calls after successful known writes and Vine-only turns. This mode cannot discover arbitrary mutations performed directly by a Vine. Native intent and result capture in a Git project check ignore rules before and after mutation, including tracked paths. Excluded edits omit native diff and patch details. Files outside the selected Git project are outside project coverage and native capture. Non-Git known-path intent retains its existing behavior. Tool arguments and explicit read-tool output are ordinary transcript data and are not filtered by file evidence capture. The UI displays this scope even when all eligible project files were captured.

A Heartwood reconciliation queue saves each finalized delta once, on settlement observation, snapshot, or startup before resume. Reopen reuses finalized diffs without reading today's files. Recovery retains an unfinished baseline or mutation intent until the native input settles. Filesystem mutation and database persistence are separate operations, not an atomic transaction. A process crash after mutation can be reconciled from the saved baseline or intent. Changes made by another process before reconciliation are indistinguishable and are reported as observed project changes, never proven tool attribution. Text capture assumes a stable local project tree. Snapshot data stays in Heartwood-owned private Pi Durable storage and does not enter model context through this document.


## WIVYN-33 current transport

Heartwood exposes only the private Electron worker port. HTTP routes, the transport option and file Action request/reply variants are removed. Capability v5 retains Skills and Activity; `actions_list`, `action_decide` and `action_resume` are rejected as unknown operations. Shared health, submission and admission envelopes remain. There are no sticky privacy markers or v1 memory migrations. Ordinary chat has no legacy dispatch policy or provider tool filtering. Frozen Task/Routine contracts and Inbox navigation target DTOs remain, but an old Action target cannot resolve an executable Action. Main accepts only version-2 pending journals. Bare single-submission journals are rejected and preserved for manual recovery. Historical protocol sections below record earlier versions and are superseded by this section where they refer to removed behavior.

## Conversation projects (WIVYN-26 and WIVYN-41)

`ConversationMetadata.project` is `null | { cwd: string, branch: string | null }`. Legacy absent values parse as null. The cwd is an absolute canonical existing directory chosen by Main. Branch is current display metadata from `git symbolic-ref`, or null for non-repositories, detached HEAD, or unavailable Git.

`chooseConversationProject(conversationId)` accepts exactly one public UUID in preload and Main. Main validates the owning sender, frame, URL, arity, and registry membership before opening the system directory picker. It returns null on cancel or the updated metadata. Its private v2 `update` carries `{ action: 'project', conversationId, cwd }`; renderer `updateConversation` permits only null cwd to remove the binding. No renderer filesystem API is added.

Heartwood commits project metadata and native `pi.agent.cwd` atomically in the existing Harness. Missing projects run in the owner's home directory. Existing conversations remain compatible, reconfiguration preserves cwd, and Heartwood exposes no diagnostic HTTP listener. Pi Durable resolves cwd at each tool use. Project selection and clearing therefore reject with `conversation_busy` while any admitted input is pending. A short Engine queue serializes admission through native submit with project mutation, whose pending check and cwd commit share one transaction. Header and Composer controls disable project changes during active or unresolved turns. Main resolves relative answer links against the selected conversation's cwd; tilde paths remain home-relative.

The sidebar groups unpinned live conversations by the full cwd, labels each group with its basename, and puts unbound chats under 日常. Equal basenames remain separate groups with full-path titles. Pins retain ordering and archived conversations remain in 已归档.


## Private home settings v17

`settings_get`, `settings_model` and `settings_skill` use strict request/reply envelopes with a UUID correlation. Model input accepts provider/baseUrl/modelId and an optional write-only apiKey. Model status contains only provider/baseUrl/modelId/configured. Unknown or secret fields in replies are rejected. A skill read binds the returned name to its request. Requests are bounded to 16,384 UTF-8 bytes, replies to 1,000,000 bytes. Main repeats owning sender, top frame, app URL, arity and schema validation. Preload validates expected kind and correlation before returning a typed value. Heartwood alone persists files and reconfigures Pi Durable. See [home settings](FILE-CONFIGURATION.md) for file formats and live update semantics.

Status: v1 root diagnostic merged; Issue #21 extends private desktop operations with explicit v2 envelopes. [Schemas](../packages/accord/src/index.ts) are authoritative. Transport schemas are strict: legacy HTTP payloads use `schemaVersion: 1`; private desktop management and scoped snapshot envelopes use version 2 while retaining v1 health, submission, admission and snapshot data. Unknown fields and unsupported versions are rejected.

## HTTP API

The engine binds to `127.0.0.1:4318`. Only no-Origin local clients are allowed: any request carrying an Origin header is rejected with 403, and there is no CORS support. Host must be the exact loopback host and port. Responses are JSON with `Cache-Control: no-store`. These controls are not local-client authentication. The adapter refuses startup when a Workspace setting is present or the database has a durable Workspace binding, even after grant revocation. No endpoint is exposed in that case; use private Electron IPC. The endpoint contract below applies only to never-granted no-workspace diagnostic databases. See [security](SECURITY.md).

| Endpoint | Result |
| --- | --- |
| `GET /health` | 200: service `wivyn-engine`, status `ok`, runtime `pi-durable`, agent `ready`, `not_configured`, `misconfigured`, or `unavailable` |
| `GET /conversation` | 200: the root conversation's [Transcript v2](#transcript-v2-wivyn-36) snapshot (newest page) |
| `POST /messages` | 202 after durable admission: `conversationId`, `requestId`, `durable: true` |
| Other paths or methods | 404 |

A submission contains UUID `requestId`, UUID `conversationId`, and `message` of 1–4,000 characters after trimming. JSON bodies are limited to 16,384 bytes. Only the single persisted root conversation is supported; unknown UUIDs return 404. A request ID is scoped to that root: identical normalized payload retries return the same admission without another turn, including after restart; changed message returns 409. The engine first reserves input in an app-owned durable document, then submits it to Pi Durable. If a crash occurs between these steps, startup submits the reservation. A reservation can therefore appear pending even if the caller never received 202; retry the same ID after an ambiguous response.

The snapshot is [Transcript v2](#transcript-v2-wivyn-36): the ordered `turns` ledger, one page of transcript `items`, and `progress`. It replaced the v1 `requests` array, whose outcomes carried only final answer text.

`progress` contains `durable: false`, ISO UTC `observedAt`, `agent` readiness, and `state`: `idle`, `working`, `awaiting_configuration`, or `unavailable`. This is an observation, not a durable event. It may change without a new committed answer. Health indicates the HTTP service is available; `agent` separately determines whether it can admit work. Keyless/misconfigured engines keep history readable and do not schedule pending work.

## Reconnection and failures

Poll the full snapshot to reconnect. There is no stream, event ID, sequence counter, replay cursor, or delta merge. Never infer completion from 202 or transient progress. An unfinished model call may restart; committed answers are not regenerated. HTTP responses can be lost after commit, so reuse request IDs rather than generating a new one for a transport retry.

Boundary errors use `{ "error": "code" }`: 400 `invalid_json`/`invalid_submission`/`request_failed`, 403 `untrusted_host`/`untrusted_origin`, 413 `body_too_large`, 415 `json_required`, 404 `unknown_conversation`/`not_found`, 409 `request_id_conflict`, and 503 `agent_not_configured`/`runtime_unavailable`. Unexpected snapshot/runtime errors return a fixed 503 rather than provider details. These errors are ephemeral and carry no persistence promise.

## Private Electron transport (Issue #13 branch)

The foundation main mediates sandboxed preload health, snapshot and submission; Issue #21 adds the narrow operations below; renderer never connects to HTTP. The same v1 health/admission/submission/snapshot schemas cross an isolated utility-process message port. Requests/replies carry correlation UUIDs, strict allowlisted operations and fixed public errors; `close` is main-only. Main verifies owning webContents, top frame and exact app-local URL; no arbitrary channels or runtime objects cross the bridge.

`getConversation` returns `{ snapshot, pending }` where pending is null or that conversation's original v1 submission persisted by main before transmission. Clear it only when the same conversation/request ID/message appears in the durable snapshot. On relaunch/reconnection, reconcile before retry: if absent, restore the immutable draft and retry its existing UUID/payload. Different payloads cannot replace unresolved admission. ACK remains admission only; assistant text comes from committed snapshot outcomes. Production has no lost-ACK endpoint.

## Issue #21 private contract evolution

The strict HTTP v1 endpoints above remain **root-only**. Desktop retains v1 health/submit/close and legacy root snapshot operations; v1 submission/admission/snapshot data shapes remain unchanged. Private v2 envelopes add:

| Operation | Input | Reply |
| --- | --- | --- |
| `list` | No payload | `{ schemaVersion: 2, conversations: [...] }` in stable creation order, including archived |
| `create` | Public UUID `conversationId` for idempotent creation | Public conversation metadata after the atomic native creation commit |
| `update` | `{ action: "rename", conversationId, title }` or `{ action: "archive", conversationId, archived }` | Updated public metadata |
| `snapshot` | Explicit UUID `conversationId`, optional `page: { before?, limit? }` | [Transcript v2](#transcript-v2-wivyn-36) snapshot scoped to that UUID |

Public metadata is `{ conversationId, title, createdAt, updatedAt, archived }`; titles trim to 1–100 characters, default `Conversation`; UTC timestamps are app metadata/admission times. No native ID/tool records/provider settings appear. Fixed errors continue using the shared v1 error envelope, adding `conversation_archived`; unknown IDs remain `unknown_conversation`, and same-conversation changed payload remains `request_id_conflict`. New admissions to archived conversations fail; previously admitted identical retries remain valid. Request UUIDs may be reused independently in different conversations. ACK means durable admission only.

Preload exposes only `getHealth`, `listConversations`, `createConversation`, `selectConversation`, `updateConversation`, `getConversation(conversationId?)`, and `submitMessage`, plus the memory, automaticMemory, capabilities and execution objects described below. No-argument `getConversation()` retains the root compatibility path. Main augments the list for renderer use with nullable `selectedConversationId` and nullable fixed `selectionWarning: "selection_unavailable"` from its separate selection file; that field is not Engine metadata. The separate main-only `selectConversation(UUID)` operation validates registry membership and persists selection; fetching a snapshot never changes selection. Each returned `{ snapshot, pending }` includes only that conversation's unresolved submission. Invalid sender/argument counts/UUIDs/actions/extra fields fail at main/Engine schemas.

`desktop-pending.json` v2 stores up to 64 distinct conversation submissions, preserving the original UUIDs and normalized text. Main rejects bare v1 single-submission journals without changing their bytes. Only strict version-2 journals are accepted; writes replace them atomically with mode 0600. Each submission inside the journal retains its existing v1 envelope. Matching one snapshot never clears another entry. Invalid/oversized/duplicate journals fail closed and are not overwritten. A different conversation can submit while another remains ambiguous. Same-conversation replacement stays forbidden until reconciliation. Correlation IDs route replies; renderer compares selected UUID before publishing a poll result or submit error. Ordinary unsent drafts remain separate and survive navigation only while the window is open.

Creation commands carry a caller-supplied public UUID. The Engine serializes creation checks and returns existing metadata for that UUID, including after reopen, without allocating another native conversation. The renderer retains a creation UUID through an ambiguous reply and reuses it on retry; successful confirmation clears that in-window retry state. An explicit new action uses a fresh UUID. Native ledger/index creation remains one commit.


## PR #22 review fixes: concurrency and storage failures

Main orders submissions per conversation, including same-ID retries, while journal read-modify-write operations share a short serialized queue. Engine IPC and ACK waiting happen outside that queue. Snapshot reads are independent; reconciliation examines the current journal under the mutation queue and removes only an exact conversation UUID/request UUID/normalized-message match. Selection has its own queue for its temporary file. Shutdown drains submissions and both file queues before closing the Engine. A lost ACK in A therefore does not hold selection, snapshots or submission in B.

The main-to-renderer submit result is validated by `DesktopSubmitResultSchema`: either the existing v1 durable admission or `{ schemaVersion: 1, code: "pending_journal_full", admission: "not_attempted", persisted: false }`. The latter applies only to a new conversation when 64 unresolved entries already exist, checked under the journal queue before any write or Engine submit. Existing retained requests can retry at capacity. The renderer releases its tentative retry identity and keeps an editable unsent draft, explicitly saying it was not sent/saved and will not survive quit. The existing entries remain unchanged.

Filesystem write errors do not return this definite-capacity rejection: rename may have committed despite an error. Main fails journal access closed for the remainder of that process to avoid overwriting uncertain disk contents. The renderer keeps the original request in-window, without promising restart durability. Relaunch rereads the actual journal; retained entries reconcile/retry with their original identity. Successful journal saves followed by uncertain Engine delivery retain the existing durable restart recovery behavior. Atomic rename and mode 0600 are unchanged; no fsync/power-loss guarantee is added.

Unreadable, oversized or corrupt selection preferences set the fixed warning, preserve the original file, and use in-memory selection for that launch. Initial selection falls back to first unarchived, then first registered conversation. History, management and admission remain available when the actual journal is valid. Restart falls back again until the owner repairs the preference. Invalid pending journals continue to fail closed.


## Private memory v3 (Issue #27)

HTTP v1, desktop conversation v2, admissions and pending journals retain their data shapes. Memory never has an HTTP endpoint. Worker requests are strict `{schemaVersion:3,id:UUID,operation,input}`; replies are `{schemaVersion:3,id,kind,value}` or `{schemaVersion:3,id,kind:"error",code}`. Preload exposes `window.wivyn.memory` with the following fixed methods, forwarded through six explicitly allowlisted channels:

| Operation | Preload method / input | Value |
| --- | --- | --- |
| `memory_list` | `list({scope?,category?})`, default `{}` | At most 256 active records |
| `memory_get` | `get(id)` | Record or null |
| `memory_search` | `search({query,scope?,category?,limit?})` | At most 10 records |
| `memory_create` | `create({id,category,scope,text,source})` | Committed record |
| `memory_update` | `update({id,expectedRevision,patch:{text?,category?,scope?}})` | Committed record |
| `memory_delete` | `remove({id,expectedRevision})` | `{deleted:boolean}` |

Canonical strict schemas bound Unicode content to 1–1,200 code points, query to 1–200, project label to 1–80, positive safe revisions, UUIDs and millisecond UTC timestamps. Text/query/labels trim. Categories are preference/project_fact/decision/experience; scopes are global or project with a case-sensitive label. Manual create accepts only manual source with an optional registered user conversation UUID, verified by Engine. Returned automatic records additionally include Engine-bound conversation/request UUIDs and evidenceHash, authority and canonical identity; automatic updates may include latestAutoEvidence. Edits preserve original provenance and set user authority.

Create retries with the same UUID and same normalized **original** payload return the current record, including after edits; different payload conflicts. Genuine edits increment revision; no-op edits still require the expected revision. Existing deletes require revision; absent deletes return false. Deleted IDs have no unbounded tombstone ledger; a later explicit create can reuse an ID as a new record.

Main validates owner webContents, top frame, exact app URL, argument count and schema before forwarding; Engine validates requests, Main validates replies, and preload validates v3 replies before publishing values. Memory requests are limited to 16,384 serialized UTF-8 bytes; replies to 3,000,000, enough for 256 maximum escaped records. Worker requests/timeouts retain the existing 64-in-flight/five-second limits. Public memory errors are only `invalid_request`, `unknown_conversation`, `conflict`, `not_found`, `capacity`, `memory_unavailable`, `runtime_unavailable`; no raw database/provider errors cross IPC.

Memory commands bypass chat admission and journal queues and never mutate pending inputs or selection. Shutdown drains admitted memory operations before closing the Harness. Uncertain replies do not prove success or failure: the UI retains request UUID/payload/revision and reconciles through get; matching current data is described as observed, not a guaranteed ACK. Same-request retries reuse identity. Panel drafts/uncertain identities remain in-window only; quitting can lose them.

HTTP rejects current/historical memory before recovery/listening and dynamically rejects supplied Agents that gained memory later, including after all active entries were deleted. Listener requests fail with fixed `private_transport_required` instead of exposing history. Corrupt memory fails startup closed. Workspace history protection remains unchanged.


## Private automatic-memory v4 (Issue #36)

Existing v1 HTTP, v2 conversation and v3 memory envelopes remain accepted. `AutomaticMemoryRequestSchema` / `AutomaticMemoryReplySchema` add strict `{schemaVersion:4,id:UUID,operation,input}` and `{schemaVersion:4,id,kind,value}` envelopes on the private Engine port only. The narrow `window.wivyn.automaticMemory` object exposes:

| Operation | Preload | Input | Value |
| --- | --- | --- | --- |
| `automatic_status` | `status()` | `{}` | `{enabled:boolean,available:boolean,blocked:boolean}` |
| `automatic_set` | `setEnabled(enabled)` | `{enabled:boolean}` | Same status after persisted policy commit |

`enabled` is the persisted user choice (default true). `available` means the configured model is ready and reconciliation has not faulted, not a guarantee of provider health or extraction accuracy. `blocked` reports suppression capacity/overflow. Fixed memory errors are reused; no raw native errors, task IDs, decisions, evidence, grant mutations or arbitrary policy fields are accepted. Main validates owning sender/frame/URL, one argument, serialized size and strict input; Engine and preload validate envelopes/replies. Existing request limits apply; these replies have a fixed small shape. Operations bypass chat/journal queues and are drained on worker shutdown.

Disable prevents new automatic scheduling/provider calls/final writes, subject to calls already dispatched. Re-enable establishes completion cutoffs atomically before enabling; old queued results cannot bypass them. Unknown legacy admission provenance stays unknown, even on private retry. This Engine-only metadata never changes a submission ACK into an answer. Manual create remains manual-only, and memory_search/read remain read-only.


## Private capabilities v5 (P1-004D)

Canonical Actions/Skills/Activity DTOs are exported from `@wivyn/accord`, with strict aggregation in `capabilities.ts`. Existing v1–v4 data/envelopes remain unchanged. No capability endpoint exists on HTTP. Requests are `{schemaVersion:5,id:UUID,operation,input}`; replies use matching `id`, fixed `kind`, validated `value`, or `kind:error` with only `invalid_request | capability_unavailable`. Main validates owner/frame/app URL, argument count, strict schemas and a 16,384-byte renderer request bound. Engine/main/preload validate replies; maximum v5 reply is 16,000,000 serialized UTF-8 bytes (bounded full action lists), plus each activity event's 1,000,000-byte bound. Existing 64 in-flight / five-second timeouts remain. These are bounds, not a large-history performance claim.

| Operation | `window.wivyn.capabilities` method | Input / value |
| --- | --- | --- |
| `actions_list` | `actions(conversationId)` | Verified UUID / up to 128 immutable ActionResults for that conversation |
| `action_decide` | `decide(decision)` | Exact version-1 proposal UUID + conversation UUID + proposal digest + approve/deny / recorded result |
| `action_resume` | `resume(input)` | Same immutable proposal/conversation/digest binding without a decision / resulting status after revalidation |
| `skills_list` | `skills()` | Empty input / bounded discovery, including enabled state and safe ordinal errors |
| `skill_set` | `setSkill(id, enabled)` | Engine-derived SHA-256 identity + boolean / refreshed persisted discovery |
| `activity_attach` | `attach(conversationId)` | Verified UUID / new stream UUID; no events before this reply |
| `activity_poll` | `poll(streamId)` | Pinned UUID / at most eight validated ActivityEvents |
| `activity_detach` | `detach(streamId)` | UUID / null after watch cleanup |

A decision ACK records consent, never proves a write. Results distinguish `proposed`, `approved`, `executing`, `applied`, `denied`, `stale`, `uncertain`, `failed`; exact reason codes are canonical. Approval starts the existing intent-before-effect service from trusted Engine logic. Private list polling reconciles lost replies without resending decisions. Terminal uncertain results require manual target inspection. No model approval/execution tool executor or second action journal is introduced.

A persisted `approved` record whose execution never started (a crash between the approval commit and the atomic executing claim) is stranded by design: startup recovery lists only `executing` intents and **never** executes an approved one. `action_resume` is the only path forward and exists solely on validated private IPC. It requires the exact proposal UUID, conversation UUID and proposal digest; it then enters the same single-claim `execute` path, which rechecks expiry, current canonical workspace grant, parent/target identity, baseline fingerprint and approval lifetime before publishing, so a second or repeated resume cannot write twice and a record that is still `proposed` is refused with `approval_required`. `conflict` means the digest did not match, `not_found` that the proposal does not exist in that conversation. The UI offers this only for `approved` records, and Deny/Approve stay disabled for every non-`proposed` status.

The activity attach handshake pins stream identity before first poll. Event version 1 includes public conversation UUID, stream UUID, snapshot generation and monotonic sequence; sequence 1 is an authoritative snapshot, later updates are complete bounded projections. Safe tools include existing read/memory tools, skills_list/skills_read and propose_text_action; unknown names become `tool`. No raw arguments, tool output, reasoning, prompts, native IDs or diagnostics are serialized. Configured private roots/credential and obvious path/key patterns are redacted from visible provisional/committed activity text. Provisional text is replaceable; only existing conversation snapshots render final answers. Native watch coalescing/overflow, transport failure and gaps require fresh attachment, never invented replay. Transport polling is a bounded delivery mechanism, not native task scheduling.


## Private execution v6 (P1-005D)

`execution.ts` aggregates pure Web/MCP/Tasks schemas through the shared package entrypoint. Strict `{schemaVersion:6,id:UUID,operation,input}` requests and `{schemaVersion:6,id,kind,value}` / fixed-code error replies cross Engine → Main → Preload → Renderer. Existing v1–v5 envelopes remain accepted. The allowlisted `window.wivyn.execution` object exposes only:

| Operations | Renderer methods | Verified data |
| --- | --- | --- |
| `web_status`, `web_set`, `web_revoke` | `webStatus`, `setWeb`, `revokeWeb` | enabled, safe provider ID, restartRequired; boolean decision only |
| `mcp_snapshot` | `mcp.snapshot` | bounded safe server/tool identities and status |
| `mcp_server`, `mcp_tool` | `mcp.setServer`, `mcp.setTool` | exact server identity; exact tool identity and vettedReadOnly=true |
| `mcp_connect`, `mcp_disconnect` | `mcp.connect`, `mcp.disconnect` | exact server ID/identity, no executable/env inputs |
| `task_create` | `tasks.create` | task UUID + origin chat UUID + request UUID + immutable trimmed instructions |
| `task_list`, `task_get`, `task_cancel` | `tasks.list`, `tasks.get`, `tasks.cancel` | conversation-bound public views; no native IDs |
| `task_attach` | `attachTask` | verified task/origin binding → stream UUID; poll/detach use existing capabilities methods |

Main keeps owning-webContents/top-frame/app-URL and argument-count validation. Engine/Main/Preload validate replies; arbitrary commands, native IDs and extra fields reject. V6 inputs are bounded to 64,000 serialized UTF-8 bytes (including maximally escaped 8,000-unit task instructions), replies to 12,000,000 (64 full bounded task views). MCP retains stricter 8,192-byte inputs / 48,000-byte replies. Main still has 64 in-flight requests/five-second waits; timeout means unknown outcome, never permission to retry an ambiguous tool call. Public failures are canonical MCP/task codes or `web_configuration_required`; no raw errors or keys cross.

Task states distinguish queued/provider_unavailable, running, committed completed answer, failed, confirmed cancelled and needs_attention. Same task or origin/request identity with changed instructions conflicts. Create UUIDs and normalized payload remain in-window through uncertain replies and panel/chat switching; refresh checks authoritative state, and same-request retries converge. There is no second task admission journal; a quit before an unknown create is confirmed can lose its in-window retry identity, while any committed task remains discoverable by list. Cancel requests do not promise rollback.

Web enablement cannot install missing native registrations. `restartRequired` explicitly reports missing startup installation; `setWeb(true)` refuses until configured/restarted. Revocation persists and gates new requests; committed context may still be reused privately. Activity tool labels additionally allow Web/MCP names; task streams use public task UUIDs and independent attachment identities with the existing ordering/resync rules.


## Private proactive v7 (P1-006D)

Production `DesktopRequest`/`DesktopReply` include strict v7 envelopes and a fixed `window.wivyn.proactive` object. Engine/Main/Preload validate version, UUID correlation, expected reply kind, serialized UTF-8 bounds, strict payloads and owning webContents/top-frame/exact app URL. V1–v6 data shapes remain accepted. V7 request/reply caps are 64,000 and 4,000,000 bytes; full text is fetched on demand, never in summary pages. Public errors are the frozen `ProactiveError` set. Wrong/extra/native fields, unsupported versions, foreign cursor stores/filters and unknown destinations reject safely.

| Operations | Meaning |
| --- | --- |
| routine_capabilities | Read current public UUID/label selections; Engine fingerprints stay private |
| routine_propose / routine_proposal_get / routine_proposal_page | Persist immutable preview or rediscover original preview/state; no confirmation by reading |
| routine_confirm / routine_get / routine_page | Exact digest + expected revision confirmation; read current definition or bounded summary page |
| routine_pause / routine_resume / routine_end / routine_run_now / occurrence_page | Revision-bound owner control and stable request IDs; bounded occurrence history |
| task_admit / task_page / task_detail / task_archive / task_close_attention | Exact manual allowance/capability review, paged history, detail, metadata archive, stopped-proof closure |
| result_get / result_reference | Fetch full committed result; bind explicit chosen result to a fresh ordinary request |
| inbox_page / inbox_get / inbox_decide | Bounded metadata, independent saved-ID lookup with destination reauthorization, explicit desired read/hidden state |
| resident_get / resident_set | Default-OFF independent resident/notification desired settings |

`task_admit` extends the frozen TaskAdmission input with required public `capabilities`. Its immutable review digest participates in the existing task/request idempotency check. Existing admission retries converge before reevaluating changed current grants; new admissions resolve exact Engine fingerprints and revalidate configuration in the same native transaction. The owner sees allowance and the reviewed selections; later unrelated grants are not inherited. `routine_get` and `inbox_get` are controlled read-only ID routes needed for navigation after list filtering/Renderer loss. Empty reads create no private marker. Wrong origin and unknown inbox IDs return the same not_found.

`PROACTIVE_REPLY_KINDS` is the fixed operation→kind map used on both sides. Main retains the existing bounded request map/timeouts; timeout is an unknown outcome. Renderer retries capture original IDs/revisions/digests and refresh authoritative pages. Filtered pages may be empty with next; follow next. `inbox_get` does not mark read or approve a target. Action and routine confirmations always use their own original digest/revision controls.

Main-only `desktopStatus` validates a bounded `DesktopPlatform` object (actual resident/notification state plus nullable itemId navigation). Separate strict host/lifecycle messages allow only settings apply, generic item notification and seal/resume hints; they expose no generic renderer IPC. Clicking a system notification resolves saved itemId through Engine, opens its destination and never marks read, approves, sends a model request or writes files.

An explicit `result_reference` binds resultId/conversationId/new requestId after Engine lookup. Renderer stages untrusted quoted text and waits for owner Send, then uses the unchanged conversation admission journal. The Engine persists `reference` provenance atomically with new admission, including after restart/retry. See [frozen semantics](P1-006-CONTRACT.md), [security](SECURITY.md) and evidence.

## Private conversation pins v8 (Issue #83)

`window.wivyn.pins` exposes `read()`, `set({conversationId, pinned})` and
`reorder({expectedRevision, conversationIds})` (T-13 / Issue #136).
Strict private version-8 requests are `{schemaVersion:8,id:UUID,operation,input}`;
`pins_read` takes an empty object and `pins_set` requires a public UUID and a
boolean desired state. `pins_reorder` requires a safe expected revision and a
unique full order of the current pinned UUIDs; it cannot add or remove pins.
There is no toggle command. Successful replies are
`{schemaVersion:8,id,kind:operation,value:{revision,conversationIds,manualOrder?}}`.
The optional literal-true marker records an explicit owner-selected ordering
mode. Absence means the existing registry-order presentation remains authoritative.
The revision is a nonnegative safe integer; the UUID array is unique and bounded
to 32. Failure replies have `kind:error` and only `invalid_request`,
`unknown_conversation`, `capacity`, `pins_conflict`, `pins_unavailable` or
`runtime_unavailable`.
Main validates owning sender, top frame, exact app URL, argument count, payload,
reply correlation and expected kind. Engine/Main bound both serialized UTF-8
requests and replies to 4,096 bytes; preload validates reply shape and kind.
The existing 64 in-flight/five-second limits apply. V1–v7 envelopes and HTTP v1
retain their existing formats and behavior; pins have no HTTP or model operation.

The Engine's version-1 native Session document `wivyn.conversation-pins` is the
only authority. An absent document reads as revision zero and no pins without
creating a document. A write checks the ordinary conversation registry and
validates all saved pins in the native transaction. Unknown UUIDs, hidden task
identities, corrupt/duplicate/unregistered saved pins and extra fields reject;
corrupt state is preserved and does not disable valid chat. At 32 pins a new pin
returns `capacity` without changing state; unpin and same-desired-state retries
remain possible. A real change increments revision once; a repeated desired
state returns the current revision. Registry/admission documents, timestamps,
archive flags, messages and native/public mappings keep their existing formats.

Pin reads and writes share a short Engine queue. A reconciliation read issued
after a mutation reply or timeout waits for earlier mutation processing. Renderer
mutation epochs, read ordering and revisions fence stale replies. Rendering uses
only confirmed state: pinned rows first and original registry order inside each
set until an explicit reorder selects manual order. Manual pins use the confirmed
UUID sequence; unpinned rows keep registry order. The title filter runs afterwards. Current metadata, selection fallback,
journals and history lookup still use the original full list. Archive is
independent and Restore remains necessary before new messages.

Reorder uses the same Engine queue and one native transaction. Expected revision
and complete current membership must match, otherwise `pins_conflict` leaves the
document unchanged. A repeat of the already-confirmed manual order returns current
state without another revision, allowing lost-ACK reconciliation. Set/unset keep
existing semantics; in manual mode a newly pinned UUID appends and unpin removes
only that UUID. Filtered drags replace visible slots in the complete order, leaving
hidden pins in their current slots. No journal, provider, model tool or Renderer
storage is added.

An uncertain reorder captures the complete original operation. A fresh read can
confirm it, authorize only an explicit original retry at the unchanged revision,
or retire it with a safe changed-pins explanation. Saving/unavailable/uncertain
operations serialize with regular set/unset. No automatic mutation replay or
revision rebasing occurs. The library cancels drag lifetimes on source/lock/filter
or composition changes; only confirmed Engine state ranks the actual rows.

A failed first read reports unavailable and disables pin writes. A later failure
retains the last confirmed presentation with a warning. An ambiguous write keeps
the captured original UUID and desired boolean, reconciles without replay, and
offers only an explicit same-desired-state retry if a subsequent authoritative
read does not confirm it. While that read is pending, retry stays mounted and
focusable with guarded `aria-disabled`; the controller also rejects retry calls.
Unavailable reconciliation disables writes. A confirming read removes retry
without replay. The retry identifies its original conversation even
when selection has changed. Disconnection disables writes and preserves loaded
history/presentation. Pin management is keyless and never requests a provider.
Unconfirmed operations live only in-window; after quit, Engine state is read
again. See the acceptance record for execution limits.

## Private Skill instruction inspection v9 (Issue #89)

`window.wivyn.capabilities.readSkill(id)` is the sole new preload method. It
requires exactly one SHA-256 Skill ID argument and creates a strict complete
`{schemaVersion:9,id:UUID,operation:"skill_instructions_get",input:{id:SkillId}}`
request. Main accepts exactly that one envelope from the owning webContents,
its top frame and the exact app URL, then forwards it over the existing private
worker port. V1–v8 retain their existing shapes. HTTP has no Skill endpoint.

Success is `{schemaVersion:9,id,kind:"skill_instructions_get",value}` where value
is the canonical `SkillInstructionsSchema`: version 1, `untrusted:true`, enabled
metadata and the existing loader's normalized instruction body. Both transport
correlation and the returned Skill ID must equal the captured request; disabled,
malformed, wrong-kind and mismatched replies fail closed. Requests are bounded
to **4,096 serialized UTF-8 bytes** and replies to **131,072 bytes**, including
the complete envelopes. Worker/Main check raw bytes, shared strict schemas check
canonical sizes, and preload validates correlation, kind, identity and reply
bytes again. Unsolicited worker correlations remain ignored. Existing 64-in-flight
and five-second transport waits remain unchanged.

Failures are only `invalid_request` (rejected arguments/envelope),
`skill_unavailable` (loader/read/settings/identity rejection) and
`runtime_unavailable` (absent Engine, timeout or invalid worker reply). Invalid
preload/Main arguments reject with fixed `invalid_request`; typed worker failures
use `{schemaVersion:9,id,kind:"error",code}`. Loader-specific errors, OS paths and
stacks are not presented. A timeout does not establish missing/disabled status
and permits only an explicit instruction-read retry.

The private Agent delegates directly to its existing `SkillsLoader.read(id)`;
no ToolTask, conversation, provider call or enablement mutation participates.
Current discovery, persisted native enablement, exact identity, canonical path,
fatal text decoding, the **16,384 physical file-byte** limit and post-read
checks remain loader-owned. No fallback by name/path/root exists. Existing sticky
Skills private-history exclusion survives disablement/configuration removal.
Inspection creates no durable document, source log or renderer persistence.

The ephemeral viewer performs one lookup per explicit open/retry, clearing old
text before the await. Generation and mounted-lifetime checks fence late replies.
Observed disappearance/replacement/disablement and initiated disable clear it;
ordinary same-ID discovery does not reload instructions or move focus/reading.
Loaded text can survive disconnection with a last-read warning; fresh attempts
fail honestly and reconnect never automatically reopens a viewer. Instructions
remain inert text, grant no permissions and do not prove historical model use.
See the acceptance record.

## Private filtered Inbox pages v10 (Issue #91)

`proactive.inboxFiltered({hidden?, unreadOnly?, cursor?, limit?})` is one fixed
read method. Both booleans default false; limit defaults to 16 and is bounded to
1–32. Its strict envelope is
`{schemaVersion:10,id:UUID,operation:"inbox_page_filtered",input}`. Success has
`kind:"inbox_page_filtered"` and the existing `PublicPage<InboxItem>` value;
errors use only the existing proactive error codes. V1–v9, including v7
`inbox_page` and its v1 cursor, keep their formats and behavior.

Preload requires exactly one input, creates the correlation UUID, and validates
the complete request. Main requires exactly one envelope, checks its owning
sender/top frame/exact app URL, validates bytes and schemas, and forwards over
the existing worker port. Worker/Main/preload validate the reply; correlation,
kind and returned filter membership must match. Complete serialized UTF-8
requests are capped at 4,096 bytes and replies at the existing 4,000,000 bytes.
Existing in-flight/timeouts and safe failures apply. There is no HTTP route.

The read predicate is `item.hidden === hidden && (!unreadOnly || !item.read)`.
A distinct signed v2 cursor binds `store:"inbox-filtered"`, the manifest's
existing secret key, both filter values, membership high-water, position and
15-minute expiry. Legacy/new and cross-filter/store cursors reject. Each call
visits at most 32 catalog positions and returns at most the requested limit;
it does not continue scanning to fill a page. Empty pages with `next` require
explicit Next page. Invalid/expired cursors report failure; Refresh inbox
explicitly starts again without the cursor.

Membership is fixed for a traversal; read/hidden flags are current at each read,
not an MVCC snapshot. Later deliveries require a fresh traversal. An item whose
flags change behind the cursor can also require refresh from the beginning.
There is no global unread count. Reads never create a native document/privacy
marker or change read, hidden, notification, approval or delivery state.
Selected details still use the existing saved-ID reauthorization and result
binding independently of list membership. See [architecture](ARCHITECTURE.md#issue-91-unread-inbox-projection)
and acceptance record.

## Private filtered routine pages v11 (Issue #93)

One additive private `routine_page_filtered` operation is exposed only as
`proactive.routinesFiltered(input)`. The complete strict request is
`{schemaVersion:11,id:UUID,operation:"routine_page_filtered",input:{activeOnly?:boolean,cursor?:string,limit?:number}}`.
ActiveOnly defaults false; limit defaults 16 and accepts integers 1–32; cursor
accepts 1–512 UTF-16 units. Unknown/coerced fields and extra/missing arguments
reject. Replies use `{schemaVersion:11,id,kind:"routine_page_filtered",value:PublicPage<Routine>}`
or the same-version fixed proactive `error` envelope. Main/preload validate
owning sender/top frame/exact app URL, argument count, full schemas, correlation,
expected kind, requested item limit and active predicate. Complete serialized
UTF-8 envelopes are bounded to 4,096 request and 4,000,000 reply bytes. Worker
reads share the existing private-operation shutdown drain. No HTTP route or
generic renderer IPC is added; v1–v10 and legacy v7 `routine_page` remain intact.

The existing Engine scanner reads physical `catalog/routines/...` and examines
at most the requested number of positions, never over 32. It does not scan ahead
to fill a page. Active-only means `routine.status === 'active'`; mutable status
is current at read time. New signed version-2 / `routines-filtered` cursors bind
activeOnly, filter name, native manifest key/store identity, membership high-water,
position and original 15-minute expiry. Changed-filter, cross-store, tampered,
expired, out-of-range and legacy/new misuse reject. Legacy proposal/occurrence
and routine cursors retain their original semantics and paths. No manifest,
row, catalog, SQL format or privacy marker changes; empty reads do not write.

An empty matching page can have `next`; continuation is explicit. Refresh starts
at page one to include new membership and changes behind a cursor. Filter state
is ephemeral within the panel; saved-routine Inbox navigation clears it and uses
existing exact UUID lookup. Filter/page/occurrence reads never replay mutations,
change lifecycle or dispatch work. Confirmed exact owner controls refresh current
filters; their existing input identities and uncertainty handling remain binding.
See acceptance/evidence.

## Private task confirmation custody v12 (Issue #99)

Main owns a separate version-1 desktop-task-confirmations.json transport journal.
It contains only explicitly confirmed normalized v7 task_admit inputs, including
ordered public capability UUID/label selections, all budgets and nullable retryOf.
Limits: one entry per origin, 64 total, 4,194,304 UTF-8 serialized file bytes;
every admit/compare request must fit the existing 64,000-byte complete envelope.
Private mode-0600 temporary write/chmod/atomic rename precedes forwarding. Uncertain
filesystem outcomes latch this journal closed until disk is reread on relaunch.
The file is unencrypted private local text, with no power-loss guarantee.

Additive v12 task_admission_compare accepts the complete immutable review and
returns the same input with matched or absent disposition. Both permanent indexes,
record, public/native binding and persisted ordered review digest must agree.
Comparison shares admission serialization but uses only native snapshots and direct
conversation reads: no commit, history refresh, scan, wake or execution. Its fixed
bound is 14 application document/view snapshot reads plus two native conversation
handle lookups, including registered source validation. Each of the two native
handles is checked through a disposable supported `viewState` mount: the native
conversation ID must match and both owner and parent must be absent (omitted/
undefined in the pinned native view, or explicitly null). Present ownership/fork
metadata, including malformed falsy values, is rejected.
Comparison examines only that metadata and never traverses the mounted entries.
Missing conversation metadata, owned/forked sources or hidden task conversations, missing proof
and inconsistent bindings fail closed. A manifest active reference contradicts
absence even when both public indexes and the task record are missing.
Old v1-v11 clients/formats and legacy task records remain compatible.

Main exposes fixed summary discovery (at most 64 public origin/task/request
bindings), exact read/reconciliation, same-envelope retry, matched acknowledgement
and absent release methods. Acknowledgement requires the Renderer to return its
accepted matching proof; Main rechecks authority before conditional removal.
Release and recovered retry require a fresh ordered absent comparison. Per-origin
operations stay ordered independently of the short shared file queue. Worker
admissions and comparisons share arrival ordering; a timeout never cancels the
original request. Quit seals forwarding and drains custody operations before close.

States are checking, matched, absent, retrying, refused/unavailable and persistence
uncertain. Reads/reconnect never forward. Matched proof permits cleanup only;
absence permits explicit original retry or guarded owner release only. Failures
retain custody and block replacement. Cleanup failure distinguishes admitted work
from uncertain local removal and never offers admission retry. No automatic expiry,
eviction, permission restoration, Action resume or new identity is added.


The production `proactive.admit` bridge uses the additive Main-only v12 custody
`confirm` operation. Its correlation-bound reply carries a strict task summary
or `{ input, code: "confirmation_full", admission: "not_attempted", persisted:
false }`. The latter is created only from a typed custody preflight exception,
before any file mutation or worker forward; forwarded errors with the same text
cannot create that proof. Preload validates the complete result, original review,
correlation and kind before exposing the fixed `confirmation_not_attempted` error.
The Renderer retires only that exact rejected in-window attempt and keeps the
draft editable with capacity/request-size guidance. Filesystem uncertainty and
post-forward failure never take this path. Existing v7 request/reply/error shapes
and legacy clients remain unchanged; Main still applies custody to legacy v7
admission forwards. V12 custody envelopes retain their 131,072-byte limit; every
actual admit/compare forwarded to Engine retains the 64,000-byte ceiling.

A successful explicit cleanup reports its captured exact envelope to the shared
in-window admission session independently of mounted/connection generations.
That identity check can retire only the matching old attempt; obsolete completions
cannot remove a replacement or update another destination. View publications
remain generation-fenced. A verified-admitted fact is retained separately from
transient errors. A cleanup persistence failure latches decisions closed and
continues announcing admitted work versus unresolved local removal through failed
discovery, reads, disconnect and reconnect; relaunch owns rereading disk.

The normal confirmation path also records complete verified-admitted identity
before attempting automatic acknowledgement. Its shared admission session retains
that fact and forwards it to recovery independently of mounted subscriptions.
Only exact, current matched proof can establish the fact; an admission ACK alone
cannot. Cleanup failure never turns that fact back into unknown admission or
enables another admission send. Both the workspace error and recovery announcement
identify the admitted task/source and distinguish unresolved local removal,
including when the uncertainty latch denies subsequent discovery/reads or the
panel is recreated. A proof for another inspected envelope cannot retarget that
view. Normal cleanup success still requires persisted removal before retiring
its matching in-window attempt.

## Manual task configuration (Issue #101)

The existing v7 admission and v12 custody formats now receive owner-configured
values from both Desktop task entry points and separate new-attempt configuration.
First successful discovery selects current choices once; subsequent refreshes
preserve explicit UUID selections, including none, without selecting new grants.
Changed/removed selected pairs require deliberate reconfiguration before review.
Editable allowance text validates existing integer 1–32 model requests, 0–128
executions and 1000–3600000 milliseconds; defaults remain 8/16/600000. Final review
copies normalized instructions, exact source, UUID-sorted ordered selections,
all allowance values, fresh task/request identities and nullable retryOf. It is
read-only until explicit edit/cancel. Only final confirmation invokes custody.

No protocol, Engine authority, accounting range, immutable comparison or recovery
format changes. An already confirmed payload always retains its original array
order and exact milliseconds through existing reconciliation/retry/cleanup;
current discovery/defaults never rebuild it. Implementation and evidence map
records unexecuted host verification separately from local pure checks.

## Exact Action destination interaction (Issue #103)

Renderer navigation carries an ephemeral public `{conversationId, proposalId}`.
Inbox still submits saved itemId for Engine reauthorization; result references
carry the validated committed result's own origin. The shared destination uses
existing v5 bounded actions_list and selects only the validated exact pair.
Existing action_decide/action_resume bind the displayed immutable digest. A
window-only operation session preserves unknown outcomes across view lifetimes;
reads and reconnect never replay mutations. Consent/outcome ACK and read freshness
remain separate, and only authoritative applied confirms publication. No wire or
storage format changes. Implementation and validation limits.

## Private exact routine occurrence v13 (Issue #115)

`proactive.occurrence({conversationId, routineId, occurrenceId})` is the sole new
method; all three identifiers are strict public UUIDs with no additional fields.
It is optional only for supplied legacy clients; production Desktop provides it.
Absent support is explicit unavailable/unsupported, without history traversal or
mutation fallback. The strict request is `{schemaVersion:13,id:UUID,operation:
"occurrence_get",input}` and success is `{schemaVersion:13,id,kind:
"occurrence_get",value:{conversationId,occurrence}}`. Errors use the existing
fixed proactive allowlist. V1–v12, cursors and native formats remain unchanged.

Both complete serialized UTF-8 envelopes are capped at **4,096 bytes**. Preload
requires exactly one method argument and generates correlation. Main requires
exactly one full envelope on `wivyn:occurrence_get`, with the existing owning
sender/top-frame/app-URL validation. Worker repeats strict byte/schema validation
and joins the existing private-operation shutdown drain. Main/preload validate
reply bytes, correlation, kind and exact conversation/routine/occurrence binding;
the existing bounded worker map and timeout remain. No generic IPC, HTTP route,
model tool or host persistence is added.

Every call checks private read access and current ordinary source registration:
the existing registry mapping, a disposable native metadata view (matching ID,
owner and parent omitted/null only), and matching admission ledger. Archive is
metadata. The directly keyed routine and occurrence records validate row/key
integrity, association and frozen occurrence source against the routine/request.
A later revision, pause/end or removed capability does not revoke historical read
authority. Missing/unauthorized bindings return `not_found`; corrupt present rows
fail closed. Current execution grants are never discovered or restored by reads.

Each invocation uses at most **8 application snapshots/native view reads plus
1 native conversation-handle lookup**, including authorization. The current
successful path uses five reads: registry, native metadata view, ledger, routine,
occurrence. It never traverses catalog/entries/transcripts or refreshes task detail,
and creates no document, commit, reconciliation, wake, admission or dispatch.
Empty reads create no private marker. These are per-call read bounds, not memory,
latency or retention claims.

The window-only receipt retains immutable acknowledgement/source/revision/control
request identity separately from last-confirmed status. `scheduledAt` labels the
Engine-saved reservation request time. An identical mutation retry returns the
original acknowledgement and cannot downgrade status or masquerade as a status
read. Explicit refresh uses only the retained triple and additionally validates
all immutable occurrence fields and any established task UUID. Failed refresh
retains labelled last-confirmed content and disables Open; disconnect invalidates
pending reads and live controls. Reconnect/remount never resends, refreshes or opens
work. Only an explicit validated saved task binding reaches the existing exact
TaskWorkspace and return path. Settlement alone never claims successful execution.
See implementation and evidence limits.

## Private Run now custody and exact comparison v14 (Issue #119)

Main owns a separate version-1 `desktop-run-now-requests.json` transport file. Each
entry is only `{input:{conversationId,routineId,expectedRevision,requestId},capturedAt}`;
Main supplies the UTC capture time and Renderer cannot forge it. Limits are one
unresolved request per routine, 64 total, unique routine/control UUIDs and 65,536
serialized UTF-8 file bytes. Reads require a regular file with `O_NOFOLLOW`, a
65,536-byte cap and fatal UTF-8 decoding. Writes use a mode-0600 temporary file,
chmod and atomic rename under a short shared queue. Unsupported, duplicate, changed
or oversized data is preserved and rejects without eviction. No automatic expiry,
recovery queue or execution permission exists; ordinary chat and manual-task
journals remain separate.

The Main-only custody bridge exposes only capture, bounded summaries, exact read,
compare, original retry, accepted acknowledgement and absent release. Capture
resolves the immutable routine/source through the existing exact Engine read,
persists the tuple before any v7 `routine_run_now` forward, and returns the original
occurrence acknowledgement. The typed preflight result may report
`admission:"not_attempted", persisted:false` only before a file mutation or forward;
filesystem uncertainty is a separate fixed failure and latches mutations closed
until relaunch. Complete custody request/reply envelopes are capped at 32,768 bytes.

Additive private v14 `run_now_compare` accepts exactly that tuple and returns the
same tuple with either accepted proof containing the original occurrence
acknowledgement, or verified absence. Both complete envelopes are capped at 4,096
bytes. Worker receipt ordering registers Run now/comparison before asynchronous
authorization, so comparison cannot overtake an earlier received mutation after a
caller timeout. The Engine authorizes current private read access and the ordinary
source registry/native ownerless-unforked/matching-ledger binding, then validates
the directly keyed `control/<requestId>` receipt, derived occurrence, frozen
source/revision/kind/reservation time and any B task identities/record/binding.
A matching control hash alone, a history-page match or mismatched reply is
insufficient. Corrupt/contradictory evidence stays unresolved. A successful read
uses at most 12 application/native-view reads plus one handle lookup, with no
commit, marker creation, catalog/entry/transcript scan, task refresh, wake,
admission or dispatch. V1-v13 retain their formats and behavior.

Legacy v7 `routine_run_now` resolves its immutable source **inside** the per-routine
custody queue, so a comparison or release cannot overtake an older forward. The v7
occurrence reply is returned immediately and custody stays; the Renderer then calls
`legacy_ack` with the exact tuple and occurrence UUID only after retaining the
acknowledgement, so a lost delivery keeps custody. `legacy_ack` is a conditional
cleanup, not a bypass: it requires the exact retained tuple and a fresh ordered
comparison yielding accepted proof whose occurrence UUID matches, and it joins the
same per-routine ordering. Absent, uncertain, unauthorized or unavailable evidence
removes nothing.

Main repeats ordered exact comparison before acknowledgement, original retry or
release. An exact repeated capture returns the committed original acknowledgement
without another Engine forward; a changed tuple conflicts. Automatic recovery never
replaces a different receipt; an explicit owner View is the only way to establish a
new exact receipt destination. Accepted cleanup removes only the matching entry and
is independent of view lifetime. Retry forwards the saved RoutineControl unchanged
under current Engine refusal rules. Release requires fresh absence. An authoritative
removal (automatic cleanup, recovery acknowledgement or guarded release) invokes the
exactly matching registered parent settlement callback before discarding it, so the
owning write finishes and cannot block a later change; removal is still recorded when
no in-window operation exists, and a mismatched or replacement tuple is never settled.
A removal also publishes a one-shot announcement that a later commit cannot replay;
focus returns to discovery only while the initiating action still owns focus, or when
its own focused control was removed without later owner movement, so a deliberate move
or direct blur keeps the owner's position and scroll. Shared settlement invalidates
matching detail, proof and action eligibility in every mounted controller (including
ones that did not perform the removal), and held read, comparison and retry replies for
a settled tuple resolve to the removal rather than republishing proof, leaving a
pending phase or invoking the acceptance callback. A later failure cannot settle a replacement or another routine. Reader state is fenced
by both read ownership and exact shared settlement: a held comparison or exact-read
reply arriving after its tuple settled publishes the removal and never accepted proof,
detail or the acceptance callback. A redirected read releases its own busy flag, and
cleanup failure never downgrades a newer ready status. A
present-but-null task manifest is corrupt evidence, not absence; only an absent
manifest proves no stale active slot survived. The Renderer discovers the tuple without
source-chat/history membership, labels local capture separately from Engine
acceptance/reservation, and never resends from inspection, remount or reconnect.
See the A1-A6 evidence record.

## Composer turn cancellation v15 (WIVYN-17)

The private desktop bridge gains one operation, `turn_cancel` (v15): preload builds the correlation envelope, Main validates the owning frame and payload, and the Engine cancels a conversation's outstanding generation. Stopping is conversation-scoped, matching what the runtime can actually abort: the live turn is aborted through Pi Durable and every queued, not-yet-started input of the same conversation is withdrawn. Cancelling never retracts saved messages; each affected request settles durably as `unanswered` with reason `aborted`, which the snapshot reports as `{status: "cancelled", partial}`. Cancel replies carry status only (`pending`/`answered`/`failed`/`cancelled`) — partial text and answers travel through the snapshot, never through the cancel reply.

`cancelTurn({conversationId, requestId})` is idempotent by request ID: an already-settled request returns its current terminal status without native work, an unknown conversation is `unknown_conversation`, and a request outside the admission ledger is `unknown_request`. The cancel is not journaled by Main; a lost cancel leaves the turn running and can simply be repeated. The request stays unsettled only for work the abort cannot reach (task-owned reference requests), and the renderer then keeps verifying by request ID. The cancel runs outside the legacy serial queue because an abort can wait for idle; it must never stall chat admission. The HTTP diagnostic remains submit-only: there is no HTTP cancel.

## Transcript v2 (WIVYN-36)

The snapshot (`SnapshotSchema`, `schemaVersion: 2`, defined in [transcript.ts](../packages/accord/src/transcript.ts)) is Heartwood's projection of a conversation's Rings: fork-aware Pi Durable history plus the live `pi.live` document. It replaces the v1 `requests` structure. The desktop v1 root `snapshot` operation is removed; `getConversation(conversationId, page?)` always names its conversation. The HTTP diagnostic returns the same shape for the root conversation.

- `turns`: the whole admission ledger in order, one `{ requestId, message, status }` per request, `status` one of `pending`, `answered`, `failed`, `cancelled`. Main's journal reconciliation and the composer read only this; they ask for `page: { limit: 0 }`.
- `items`: one page of the ordered transcript. Every item has `seq` (its position in the whole projection), `requestId` (null when the entry belongs to no admitted request) and `live`. Types: `message` (`role` `owner` or `wivyn`, `text`), `reasoning` (`text`), `tool` (`callId`, `name`, `arguments`, `status` `pending`/`running`/`done`/`error`, `output` text, `truncated`, `details`, `contentType`), `ask` (see below), `error` (`code: "provider_failed"`, after a failed turn's items) and `partial` (text committed before the owner stopped the turn).
- `contentType` is decided by Heartwood: `terminal` for `bash`, `diff` when `details` carries a `diff` string (`edit`), `file` for `read`, otherwise `json` when the output parses as a JSON object or array, else `text`.
- Live items come from the in-flight generation and running tool slots; the next read may replace them. Committed items never change `seq`, except that a tool item's status, output and details fill in when its result commits.
- Paging: without `before`, the newest `limit` items (default 100, at most 200); with `before`, the `limit` items just before that `seq`. `page.before` is the cursor for the next older page, or null at the first item. Each text field and every string inside `arguments`/`details` is capped at 65,536 characters.

Each read projects the whole history; caching the committed projection is a follow-up if long conversations make polling slow.

## Ask v16 (WIVYN-40)

An `ask_owner` call whose arguments are valid is projected as an `ask` item instead of a `tool` item ([ADR-0016](DECISIONS/0016-ask-owner.md), schemas in [ask.ts](../packages/accord/src/ask.ts)): `callId`, `question`, `detail` (or null), `options` (`{ label, description }`, at most four), `allowText` (false only with options), `status` and `answer`. `status` is `open` while the turn waits on it, `answered` once its result carries the answer, and `cancelled` when the call failed or its turn settled without an answer. An open ask is `live` while its call runs.

`answerAsk({conversationId, callId, answer})` (private desktop IPC v16 `ask_answer`) saves the answer and wakes the call. It is idempotent: the same answer again returns it, a different one is `answer_conflict`. `unknown_ask` means no call is waiting (never asked, stopped, or not yet resumed after a restart), `invalid_answer` an answer outside the options when only options are allowed, `unknown_conversation` an unregistered conversation. Main keeps no journal: after a lost reply the renderer resends the same answer. The HTTP diagnostic has no ask operation.

## Composer v18 (WIVYN-39)

`composer_get` takes `{conversationId}`. `composer_model` takes `{conversationId, modelId}` and changes only that conversation's native `pi.agent.model`. Both use strict private v18 envelopes, public UUID correlation, a fixed `composer` reply, and `invalid_request` or `runtime_unavailable` errors. The fixed preload `composer.get` and `composer.model` methods accept exact arity. Main checks the owning sender, top frame, app URL, schemas, and complete UTF-8 bounds of 4,096 request bytes and 65,536 reply bytes. Main and preload bind replies to the request ID and conversation. Model writes additionally require the returned current model to match the request.

The value contains `conversationId`, configured `models` with `id`, `label`, and `provider`, nullable `current`, and nullable `context`. It never includes credentials, provider objects, transcripts, or native IDs. The gateway catalog contains the default and optional additional IDs from the same model configuration. Selection uses Pi Durable configure, persists in SQLite, survives startup and extension refresh, and falls back to the default when the configured catalog removes it. An already prepared generation retains its captured model. Composer disables model changes during an active turn.

Context reads the active fork-aware native `conversation.context()`. `reportedTokens` is the newest applicable provider usage total after the latest head marker, or null. `estimatedTokens` sums Pi AI's message estimator after that report, or across all active messages if no report exists. `tokens` is their sum. This matches the pinned Pi Durable 1.2.0 compaction estimator, rather than lifetime spend or transcript-page size. `limit` is the actual configured runtime model window, currently the gateway adapter's conservative 32,768. Runtime defaults determine `compaction.enabled`, `blockingAt`, and nullable `backgroundAt`; `compacting` comes from `pi.live.compactions`. Threshold distance is an estimate, not a countdown guarantee. Pi also requires a compressible prefix and keeps recent content. The current default background threshold is negative for a 32k gateway window, which the UI displays as already reached. Newly rendered prompt changes can alter the next preparation's estimate.

Composer receives the required nullable `ConversationMetadata.project` and uses the Main-owned `chooseConversationProject(conversationId)` bridge. The project chip and header share the persisted directory binding. Model changes preserve cwd, and project changes preserve the selected model.

## Opening links (WIVYN-27)

`openLink(target)` (private desktop IPC `open_link`, no Heartwood call) opens a link from Wivyn's answer outside the window, which itself never navigates. Main reads the target with Accord's `linkTarget` ([open-link.ts](../packages/accord/src/open-link.ts)) and does not trust the renderer's reading: `http`, `https` and `mailto` URLs open in the browser; a `file://` URL, an absolute, `~`-based or relative path (with an optional `:line[:column]` or `#Lline` suffix, which is dropped) opens in a text editor when it names an existing regular file. Relative paths resolve against the home directory. The reply is `{ok: true}` or `{ok: false, code}` with `invalid_link` (any other scheme, an anchor, a protocol-relative URL), `file_unavailable` or `open_failed`; the preload rejects with that code. A target is at most 2048 characters.
