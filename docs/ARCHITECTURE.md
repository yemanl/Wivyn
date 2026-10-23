# Architecture

Status: **Pi Durable + SQLite Engine merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4)**. Electron Desktop and real Playwright window E2E are merged. Issue #21 adds independent durable conversations on this baseline. Installer/release packaging remains deferred. See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [DESKTOP](DESKTOP.md) and [E2E](E2E.md).

## Current implementation

`apps/web` validates health through `packages/contracts`; it remains a connection diagnostic. Node HTTP in `apps/engine/src/server.ts` validates Host, Origin, JSON size, and submissions. `agent.ts` alone owns the actual Harness and SQLite. Its per-conversation admissions v1 document stores the stable UUID and ordered immutable request reservations; the session registry maps public UUIDs to native handles. It reconciles admission before resuming configured work. Snapshot translation reads native committed answers and exposes app schemas, never raw runtime records. `provider.ts` owns explicit model configuration and credentials. Issue #19 adds an opt-in read-only workspace extension; without a grant the registry contains no file tools.

An exclusive engine directory lock protects the single-writer invariant; stale locks require manual recovery. Shutdown aborts unfinished generation, awaits Harness close, then releases ownership. Missing configuration leaves pending work paused. See [run and recovery instructions](../README.md).

The GUI imports no engine code. Development resolves shared schemas using the development condition. Builds emit contracts before engine and web assets. The root supervisor loads .env only into the engine child and stops both services on signal or startup failure.

## Electron Desktop implementation

```text
Real desktop app (Electron)
  |- Main: lifecycle, permission checks, strict IPC validation
  |- Renderer: React + TypeScript, sandboxed, local assets only
  |     |- Preload: contextBridge allowlisted, app-owned operations only
  |- Supervised Agent worker (prefer tested utilityProcess)
       |- Node.js + TypeScript + Pi Durable / Pi AI
       |- Engine-owned SQLite and provider configuration

Playwright E2E --> launches actual Electron window, drives React controls
           --> validates committed Pi Durable/SQLite outcomes & restart
```

Electron 44.7.2's `utilityProcess.fork` runs the built Engine ESM with embedded Node 24.21.0. Real-window E2E exercises Pi Durable 1.2.0 and node:sqlite, including interrupted generation and full app restart. Development uses the same build and process paths; installer packaging is untested. No renderer direct SQLite, `ipcRenderer`, Node API, provider keys, shell, or generic IPC. Existing HTTP dev tests remain until Desktop IPC replacement is proved. See [DESKTOP](DESKTOP.md) and [SECURITY](SECURITY.md).

## Historical browser-centric planning sketch (superseded for product UI)

The following browser target is retained for historical context only; it is **not** the Desktop product architecture. The historical diagram predates P1-004D approvals/activity; current memory integration is described below.

```text
Local browser GUI (React / Vite)
    | validated commands + typed events
    v
Engine API (Node.js, bound to loopback)
    |-- Auth / origin check / policy and approvals
    |-- GUI event adapter: snapshots, deltas, reconnect
    |-- Memory plugin (explicit and editable)
    |-- Coding tools in restricted working directory
    |-- Pi Durable adapter (isolate experimental API)
           |-- Pi Durable Harness + registry + tasks
           |-- Pi AI model access
           +-- SQLite storage (engine is sole writer)
```

Separate layers prevent GUI rerenders or transport reconnections from changing agent execution semantics. The GUI must never read/write SQLite directly.

## Pinned runtime validation

The upstream README for `@earendil-works/pi-durable` 1.2.0 calls the library **experimental**. It documents `Harness.open()`, `harness.root()`, `submit()`, `wait()`, `harness.resume()`, `requestId` for duplicate admission, named extensions, and `openNodeSqliteStorage()` from `@earendil-works/pi-durable/storage/sqlite/node`. The harness records commits; tool replays depend on the tool's declared replay safety. Reusing an externally side-effecting tool is NOT guaranteed exactly-once.

Issue #3 validates installed 1.2.0 declarations and source for Harness.open, root/configure, versioned documents, submit request IDs, read-only viewState, close, resume, and Node SQLite storage. Offline tests exercise actual settlement and reopening. This document is not an API transcription.

## Current transport and recovery

[Contracts](CONTRACTS.md) defines strict HTTP admission and full snapshot polling. Reconnection reads current committed state; ephemeral progress is explicitly marked. HTTP has no stream or replay cursor; private Activity v5 is described below. An incomplete provider call may be repeated, but native request IDs and the app ledger prevent duplicate committed turns. Durable transcript storage is not long-term preference memory.

## GUI performance

- Independent render subscriptions for current conversation, activity, and diagnostics.
- Stream text in bounded batches; avoid re-rendering the entire transcript on each token.
- For long conversations virtualize the list and preserve stable row IDs.
- Measure local render latency separately from upstream model token time.

## Extension path

Phase 1: core chat and read-only tools. Phase 2: explicit memory and restricted coding tools. Phase 3: specialist agent delegation via a separate adapter, possibly Pi Coding Agent. Add only after real need and tests.

## Open questions (decision required before implementation)

- Historical event replay and protocol pagination remain open; P1-004D uses bounded snapshot resync.
- Broader operations and hostile-filesystem isolation require a separate decision.
- Pagination and a cursor design before adding incremental transport.

Main serves only bundled allowlisted assets from `wivyn://app`, validates sender/frame/URL and strict DTOs, and forwards requests over the supervised worker port. Journal mutations serialize briefly in main; per-conversation submission ordering keeps Engine ACK waits outside the journal queue; `desktop-pending.json` retains normalized payloads/UUIDs per conversation across ambiguous delivery and restart. Main clears each conversation entry only after an exact conversation/request/normalized-message snapshot match. This sidecar is not SQLite and does not alter the Engine schema. Renderer polls sequentially, shows only committed answers, and restores/retries the retained payload when absent from history. See [private contracts](CONTRACTS.md) and [E2E evidence](evidence/issue-13/README.md).

## P0-004 tool execution and recovery

`workspace-tools.ts` constructs three typed `defineTool` registrations from the current trusted startup grant. `agent.ts` installs the named `wivyn.workspace` extension in `createRegistry`, opens the real Harness, binds the grant identity in a versioned conversation document, and configures the root's exact tools/extensions before resuming admissions. No substitute tool-call loop or upstream storage migration exists. Conversation snapshot DTOs remain v1; snapshots still expose only committed final text and safe status. The renderer cannot grant access, inspect SQLite or call tools directly.

Installed Pi Durable 1.2.0 `ToolTask` version 2 records a validated `execute` checkpoint and replay policy before calling `execute(args, api, context)`. Results settle into `ToolResultEntry` transcript records with task receipts. Our read tools return bounded JSON text or safe `isError` results; cancellation follows Chord's `context.abortSignal`. They do not use the runtime environment or nested `executeTool`. Tool availability is enforced by the registry, including fabricated model calls.

Recovery of an uncommitted read requires both stored and current `replay: "safe"`; it rechecks current filesystem policy and may see changed source content. With no current implementation the native task settles an `interrupted` result. Committed results are reused while an interrupted subsequent generation is retried. An already prepared generation preserves its historical context/tool schemas; removing a grant does not erase prior content or rewrite this checkpoint. The current registry still refuses new execution. A workspace identity change is rejected to avoid retargeting pending calls. Native requestId admission plus the unchanged app payload ledger continue to prevent duplicate user turns; file reads and provider requests are not exactly-once or a filesystem snapshot.

See [actual API and test evidence](evidence/issue-19/README.md) and [supported filesystem trust boundary](SECURITY.md). Future side-effecting tools require approval and durable external-effect semantics before registry expansion.

## HTTP capability restriction after PR #20 review

HTTP startup calls `openAgent` with an internal `transport: "http"` restriction. A present Workspace setting rejects before opening storage; a persisted grant identity rejects before configuring/resuming any pending task. The existing startup catch closes Harness/SQLite and releases ownership. The Agent reports an Engine-only `requiresPrivateTransport()` asynchronous check derived from current/prior grant and current sticky memory history; `startEngine` requires it to be explicitly false, and closes/rejects supplied private Agents before creating the server. Electron's default private Engine entry remains unchanged. This check is not a renderer DTO or caller-supplied permission. No authentication framework or additional process is introduced. Historical file-derived data remains IPC-only after grant revocation; never-granted HTTP diagnostics retain the old behavior.

## Issue #21: one Harness, independent user conversations

The Engine owns a version-1 session document `wivyn.conversations`. Its ordered array maps stable public UUIDs to native numeric conversation IDs, with title, UTC creation/update timestamps and archive flag. Array insertion order is the deterministic list order; rename/admission/archive do not reorder it. Native IDs never cross the renderer boundary. Only registered user conversations appear; task-owned conversations/forks are not enumerated as chats.

Bootstrap reads the existing root's unchanged `wivyn.admissions` v1 ledger and initializes the absent session index in one commit. Existing invalid indexes fail closed. The first entry must retain the exact root native/public IDs. Each additional `harness.createConversation({ ownership: { kind: "ownerless" }, agent, init }, context)` initializes its ledger and adds its registry entry inside the native creation commit. Creation retries use the same caller-supplied public UUID; a serialized Engine creation check returns the existing entry before allocating another native handle. No upstream tables/schema are changed. Reopen uses `harness.conversation(nativeId, context)` and checks each mapping against its ledger. All handles receive current model/tool selection before the first submission enables session scheduling. Reconciliation walks every ledger, including archived conversations, then resumes native work.

Each snapshot and submit resolves the public ID explicitly. Native `submissionByRequest(conversationId, requestId)` and the unchanged per-conversation ledger isolate duplicate/conflict checks. Switching changes only renderer selection: no abort, Harness close, reset or context copy. Archive rejects new inputs but permits identical existing retries and leaves tasks recoverable. Updated time records app metadata/admission changes; it is not an answer timestamp or task event stream.

The historical workspace binding remains on root as the database-wide security marker. Every user conversation uses the same current trusted grant and exact authorized tool selection; no conversation chooses a filesystem root. HTTP retains its v1 root-only contract and grant-history prohibition.

Desktop main persists `desktop-pending.json` as `{ schemaVersion: 2, submissions: [...] }`, at most one immutable unresolved input per conversation (64 total). It accepts legacy single-v1 submissions unchanged. Snapshot reconciliation removes only an exact conversation/request/message match. Atomic private writes occur before transmission; journal mutations use a short shared queue, submissions use independent per-conversation queues, and selection writes use a separate queue. No shared file queue waits for Engine IPC. `desktop-selection.json` contains only a version and selected UUID, separate from submitted requests. It restores a known selection (including archived); absent/unknown selection falls back to first unarchived, then first registered conversation. Renderer maps retain ordinary drafts and snapshots in-window and reject responses for other selected IDs. Full snapshots remain unpaginated; there is no new scheduler or runtime.

PR #22 review recovery semantics: capacity is a validated definite pre-admission rejection, leaving an editable unsaved draft; uncertain filesystem errors fail journal access closed until relaunch. Corrupt selection preferences warn and use deterministic/in-memory fallback without rewriting the file or denying durable history. See [contracts](CONTRACTS.md#pr-22-review-fixes-concurrency-and-storage-failures).


## P1-002D: native Session memory integration

The existing store factory binds once to the Engine's existing Harness. `wivyn.memory.store` v2 (native migration from v1) is the memory authority: a Session document with up to 256 active records and a sticky `everWritten` marker. Native `snapshot`/`commit`/`tx.doc` provide reads and atomic writes; no SQL schema changes, index, secondary database or transcript ingestion is introduced. Canonical domain DTOs now live in `packages/contracts/src/memory.ts`, with the Engine domain re-exporting them and retaining its internal store error.

Before opening the Harness, private mode installs `createMemoryExtension(reader)` as `wivyn.memory`, using a deferred read port bound to the real store immediately after open and before any scheduling. All registered root/additional/restored conversations receive both memory tools and the current `wivyn.workspace` extension, if granted, before admissions can resume. Newly created ownerless conversations use the same configuration. HTTP mode installs no memory extension, validates sticky history immediately after open, and rejects ever-memory storage before configuration/recovery.

Manual memory operations use private v3 IPC independently of chat/journal queues. Engine validates optional source UUID against the user-conversation registry; native task-owned handles are never registered as sources. The existing React MemoryManager uses the preload client and remounts by verified selected UUID. Busy/uncertain writes disable sidebar navigation until reconciled. Manual management makes no provider call. Automatic extraction is connected separately below; no model-write tool or unconditional prompt-memory injection exists.

The dynamic Engine-owned transport check combines workspace history and `hasEverStored()`. HTTP startup checks supplied Agents anew; each request checks again, and snapshots recheck after reading before publication. HTTP passes an Engine-only transport tag into Agent submission. A short promise queue shared with memory creates covers the fresh privacy check, app reservation commit and native submit, so no first-memory write can interleave between those steps. Native submit returns after admission; the queue never waits for model completion, and private submissions bypass it. The original v1 diagnostic behavior remains for never-memory/never-workspace data. See [private contracts](CONTRACTS.md) and [privacy limits](SECURITY.md).


## P1-003D: native automatic memory

One Engine, Registry, Harness and SQLite remain. Private startup installs the task-only `wivyn.memory.auto` extension before `Harness.open`, alongside `wivyn.memory` and any granted workspace extension. Every root, restored and new registered ownerless conversation receives the same model and extensions; no memory-write tool is registered. HTTP mode never installs/binds the automatic extension.

```text
private user admission + origin family document (one commit)
  -> native Conversation input -> committed done/answered Submission
  -> subscribeCommits sync signal -> one coalesced deferred reconciliation drain
  -> persistent native cursor + per-request receipt + background Task reservation
  -> B resolve -> extract (configured Pi AI Models, bounded user input only)
  -> durable validated candidate checkpoint
  -> existing HTTP first-memory coordinator
  -> runtime.commit: C advisory plan -> A live atomic write checks
                   + B receipt/capacity + terminal native Task
  -> Session store v2 / policy -> existing SQLite -> read-only memory ToolTasks
```

The observer does no inference or awaited work and retains one pending signal, not a publication queue. Each conversation reconciles bounded native entry pages; request offsets count matches whose native `Submission.answer` equals that assistant entry. Native task terminal commits signal capacity recovery; no timer polling or custom task runner exists. The current Engine adapter locates matches in the existing admission ledger with `tx.submissionByRequest`; this is a full-ledger lookup with bounded output pages, not an indexed large-history performance claim.

Before any admission replay/resume, absent completion cursors baseline at the newest entry without importing history. Existing persisted cursors recover newer completed work. Newly created conversations initialize before returning to callers. B rejects wrong registry/native mappings, owners/parents, failed/pending submissions and non-successful assistant entries. `wivyn.request-origin` v1 is a conversation-scoped native document family keyed by request UUID; its default is unknown. Only a new Engine admission stores private/http in the same commit as the v1 ledger append. Retry never changes origin. Public DTOs and old admission documents retain their formats.

The extractor consumes exact current native user input, never tool output or assistant claims. A positive grammar prefilter avoids calls for statements the reviewed verbatim validator could not accept. Pi AI uses the existing configured Models collection/model, no alternate credentials. One live provider promise owns the extraction slot; attempts are consumed durably before dispatch. Validated candidates are checkpointed before planning. C uses canonical A decision/record types and persisted SHA-256 suppression keys. C is advisory; A rechecks live policy, original identity, authority, revision, uniqueness, suppression and capacity in B's final `runtime.commit`. The Engine application port returns the actual number of A outcomes `added`/`updated`, bounded to the batch size. B persists that count in the native task result and marks both task result and receipt skipped when it is zero. NOOP/refusal outcomes never count as writes; count validation and finalization stay inside that same transaction.

The same short `httpAdmissionQueue` covers HTTP privacy check/app reservation/native submit, manual create and automatic final commit. Extraction/retries never hold it, and private chat admission bypasses it. Unsubscribe/stopped drain precedes Harness close. Unexpected reconciliation faults stop further automatic scheduling and make status unavailable; no corrupt cursor/policy is reset. Keyless startup keeps management available and native pending work paused.

OFF persists in the Session policy. Scheduling, provider dispatch and final apply recheck policy. An already-sent call can finish but cannot write while OFF. Re-enabling atomically stores each registered conversation's latest entry in `wivyn.memory.learning-boundary` and enables policy. Private-request validation rejects completions at/before that boundary, including previously reserved jobs. Only later completed turns qualify. It does not scan/import disabled history.


## P1-004D lifecycle and capabilities

One shared registry installs `wivyn.skills` (when explicitly configured), `wivyn.actions` (private + currently granted workspace), existing workspace/memory extensions and automatic-memory tasks **before Harness.open**. Installed 1.2.0 source confirms open restores scheduler state with execution disabled; configure does not resume it. Deferred Skills and Actions forwarding ports reject until bound. After open: validate private-history markers, persist the sticky Skills history marker, initialize loader/settings, verify the database-bound canonical workspace, bind the action store/filesystem/service and reconcile all executing intents. Verify/configure every registered conversation and initialize automatic-memory recovery before any submit/resume.

The registry is global: an Actions extension cannot capture root's public UUID. The proposal tool uses invocation `ToolExecutionApi.conversationId`; Engine resolves it through Session registry plus the native ledger to a verified public UUID. New/restored conversations share this implementation and exact extension selection. The unsafe proposal ToolTask never owns filesystem execution. Only private consent calls service.decide; trusted Engine calls service.execute after persisted approval. A bounded in-memory set tracks live promises for graceful shutdown, without storing/replaying another queue. Restart only calls pendingRecovery/reconcile, including keyless/revoked-grant startup; approved-but-not-started records are never executed automatically.

A crash between that approval commit and the executing claim would otherwise strand the record permanently, because pendingRecovery selects only `executing` intents and the review UI disables Deny/Approve for any non-`proposed` status. The Engine therefore exposes one additional private operation, `action_resume`, which requires the exact proposal UUID, conversation UUID and digest and then enters the same single-claim `execute` path with full revalidation (expiry, current canonical grant, parent/target identity, baseline fingerprint). It is the reviewed fail-safe alternative to auto-executing recovered approvals: no retry loop, no background worker, no second journal and no duplicate write. The renderer surfaces it only for `approved` records.

`WIVYN_SKILLS_DIRECTORY` is an explicitly configured absolute local root. Existing canonical-root policy checks platform, symlinks, data exclusion and sensitive names; Skills and workspace trees must be disjoint. One loader binds to `createSkillSettingsPort(harness)` and its existing `SkillSettingsDoc`. The extra Session `wivyn.skills.history` sticky boolean records private context potential before model configuration, even with zero enabled Skills. Settings-document presence also conservatively blocks HTTP. Removing configuration never declassifies history. No new provider, framework or storage exists.

Activity derives from native `attachActivity/projectActivity`, never a second Agent store. A private window owns one current chat attachment; P1-005D additionally permits independent task attachments under an eight-attachment Engine bound. The Engine serializes attach/poll/detach control in its existing command queue, and mailbox capacity is eight validated events. Poll drains a bounded batch every 150ms after the prior reply; an empty mailbox returns immediately. The attach response is delivered before any poll. The renderer pins conversation/stream, then `beginActivity/reduceActivity` checks sequence/generation. Overflow, native watch replacement, gaps or transport failure clears provisional state and creates a fresh attachment/snapshot. There is no historical cursor/token replay. Native tasks keep running independently of observers. Close detaches watches, drains live action promises and existing memory work, closes Harness, then releases the exclusive ownership lock.

See [private v5](CONTRACTS.md#private-capabilities-v5-p1-004d), [security](SECURITY.md#p1-004d-skills-actions-and-activity) and [observed evidence](evidence/p1-004d/README.md).


## P1-005D Web, MCP and user tasks

The production `desktop.ts` entry invokes the private worker service; it does not start HTTP. The separately compiled E2E worker injects offline search/HTML transport seams and is selected only by the test Main build. Production Main eliminates that branch. All runtime imports use compiled `@wivyn/contracts`; fixture/test support is absent from production entrypoint imports.

Startup ordering is authoritative: install guarded extensions → open the existing Harness paused → validate all sticky privacy documents, even with removed configuration → bind Web/MCP settings, workspace and Actions → verify/configure every ordinary handle → bind task origin/current-capability dispatch gates → reconcile all task bindings and quarantine unsafe/attention native checkpoints → reconcile automatic memory → replay ordinary admissions/resume. In Pi Durable 1.2.0, submit/abort/idle waits can enable global scheduling; none may precede quarantine. Configuration alone does not resume work. No second scheduler, Harness, task database or Agent loop exists.

`execution-config.ts` reads trusted Engine startup configuration. Web's concrete Brave adapter has a fixed HTTPS endpoint, credential header, abort handling, no redirect/fallback and bounded JSON body. Page reads retain the reviewed public DNS and verified socket-peer policy. `wivyn.web.history` persists sticky privacy plus owner revocation before use. A false initial capability installs no tools; later startup installation requires explicit configuration and restart. Once installed, private enable/revoke changes do not pretend to erase prepared/historical context.

`createMcpExtension` registers model ports before open, and binds only list/call to one `McpService` after open. Management ports never reach the model. `WIVYN_MCP_SERVERS` supplies validated fixed local configs; an unavailable identity becomes a failed/disabled optional server rather than a boot failure. Durable settings still validate first and preserve privacy. Only explicit owner Connect spawns through `SafeStdioTransport`; consent persistence is not a reconnect schedule. Shutdown stops MCP and joins Harness shutdown before releasing the Engine lock.

`wivyn.tasks` maps public IDs and exact request content to hidden ownerless native handles; ordinary `wivyn.conversations` is unchanged. Engine configuration gives tasks only explicit Web/MCP/workspace/Action registrations and immutable permission ceilings (hashed workspace identity, selected Web provider, MCP server + executable identity + tool identity). Current policy may narrow but never widen them. The guarded execution implementation resolves every native caller transactionally: ordinary callers require registry + admission-ledger membership; hidden callers require task binding, live status and current ceiling checks. The Action tool then resolves the verified originating public chat for exact existing owner review. No hidden handle is registered as a chat.

`resolveNative` refreshes the actual transactional row, including native tool error entries, and the dispatch transaction commits refusal/quarantine state before returning a safe error. This avoids losing attention changes by mutating parsed copies or rolling back on refusal. Task observation verifies its public binding and uses its public task UUID as the Activity identity; native handles stay Engine-only. Independent task attachments use existing v5 poll/detach and bounded snapshot resync, without disconnecting chat observation.


## P1-006D proactive production lifecycle

The existing private worker now composes A `createRoutineService`, B `createTaskLifecycleService`, and C `createInboxService` on the same paused Harness. The task service replaces the legacy writer, preserving migration evidence, public bindings and four-slot occupancy. `provider.ts` installs an Engine gate in the selected pinned OpenAI stream implementation's injected fetch; it runs on every physical HTTP attempt. Generation hooks associate native task/ordinary/automatic contexts with the abort signal. Every guarded tool implementation separately reserves using its actual native `taskId` and SHA-256 argument payload before calling the original implementation. Budget rejections persist quarantine before throwing. Task compaction declines rather than making an unmetered call.

A's transaction-only `verifyAndBind` is called inside B reserve/native admission. Commit precedes start; the bounded one-second Engine wake runs deadline reconciliation → A reconciliation → B recover/start → C reconciliation. Wake hints contain no execution facts and are coalesced. Shutdown seals new work and clears the timer before joining existing queues and native close. No renderer listener, Activity event or ephemeral timer manufactures durable completion.

`delivery.ts` merges the replayable B journal and existing Action proposal facts into 32-entry native Session catalogs for C. It commits deduplication and source-through together; C independently commits Inbox facts and consumed-through. Proposal IDs and task/result IDs remain distinct targets. Current target lookup is repeated before notification navigation or owner review. Claim-before-notify stays C's native state; Main never resends claims.

`desktop-host.ts` defines a separate validated Main↔Engine host-call/lifecycle envelope. Engine owns desired settings; Main owns actual tray/window/notification availability. `desktopStatus` returns only bounded platform status/navigation facts. Main's single-instance lock and the Engine data lock prevent parallel owners; activation recreates only BrowserWindow. Quit seals first, then joins journals/commands, disposes notification and tray resources, closes MCP/Harness and releases storage ownership.

Renderer `ProactivePanel` composes the existing controlled RoutineEditor/Center and Inbox/ResidentControls. `TaskWorkspace` composes paged TaskHistory/Result components in both existing Tasks and the new panel; no second task implementation exists. Results remain in Engine catalogs. `useConversation.stageResult` stages a quoted untrusted excerpt; private result-reference binding classifies the subsequent ordinary journaled request as `reference`, never automatic-memory evidence. See [protocol](CONTRACTS.md#private-proactive-v7-p1-006d) and [integration evidence](evidence/p1-006d/README.md).

## Issue #83: independent native conversation pins

The existing Harness owns one additional version-1 Session document,
`wivyn.conversation-pins`, containing a monotone revision and at most 32 unique
registered public conversation UUIDs. `conversation-pins.ts` uses the same native
`defineDoc`/`snapshot`/`commit`/`tx.doc` patterns as the existing Session stores;
reads do not acquire an absent document. Writes validate registry membership and
the complete saved pin set in one commit, independently of admissions/model work.
A short read/write queue makes reconciliation follow earlier mutation processing.
Shutdown drains that queue before closing the existing Harness. Corrupt pins
remain unavailable without failing otherwise valid chat startup or resetting data.

Private v8 adds two fixed operations through the existing worker/Main/preload
boundaries. The renderer's independent pin controller fences stale reads by
mutation epoch, read order and native revision, retains immutable desired-state
retries, and never owns durable pin authority. Sidebar ordering is a stable
partition of the full validated list before title filtering; selection and
reconciliation continue using the original registry order. Per-conversation
history, drafts, Find, scrolling, running tasks and selection storage retain their
existing owners. No SQL, sidecar, runtime/tool/provider or registry migration is
introduced. See [contract](CONTRACTS.md#private-conversation-pins-v8-issue-83) and
[validation limits](evidence/issue-83/README.md).

## Issue #89: explicit enabled-Skill instruction inspection

The existing Skills & actions panel composes one ephemeral instruction viewer.
Its only read path is `capabilities.readSkill(id)` → strict private v9 Main
allowlist → existing worker service → private Agent → the same
`SkillsLoader.read(id)` used by the native model read tool. Main/preload validate
correlation, complete-envelope byte budgets and the exact enabled identity.
No filesystem API or Engine import enters the Renderer; no model call, native
task, new durable state or additional loader is introduced.

`SkillInspectionController` captures the Engine-derived identity and advances a
generation on each explicit attempt, close, invalidation or disposal. Metadata
polling observes availability without prefetching bodies. Initiated disable
invalidates before the existing settings mutation; unknown settings replies do
not restore old text. Identical metadata refreshes preserve the viewer, focus and
reading position. The shell's existing conversation key/panel unmount owns its
lifetime; chat, draft, Find, pins, admission and mutation recovery retain their
existing controllers. See the [v9 contract](CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89)
and [validation limits](evidence/issue-89/README.md).

## Issue #91: unread Inbox projection

The existing Inbox service shares one bounded catalog scanner between legacy
hidden-only pages and new hidden/unread pages. The manifest, rows, catalogs,
read/hidden decisions and notification state retain their native formats. New
v2 cursor signatures reuse the existing manifest key with a distinct protocol
and store discriminator. The additive private v10 read reaches the same Agent
and Harness through one allowlisted Main/preload method; SQLite stays Engine-only.

`ProactivePanel` composes a page-only generation controller alongside its existing
saved-item/result selection controller and retained mutation closures. A filter
change clears incompatible rows/cursor before awaiting. Reads fence stale success,
failure and unmounted lifetimes; beginning a decision invalidates earlier page
reads, and a confirmed decision refreshes the first page with current filters.
Page reads do not lock chat navigation or replay decisions. Selection/result state
is independent, preserving an open result's Find and reader when a row leaves the
filter. The controlled Inbox explains outside-filter selection without replacing it.

Filter booleans live only in the panel instance. Tabs preserve them; panel or
conversation remount and Renderer recreation reset them. Loading, unavailable,
confirmed empty and stale confirmed pages have distinct presentation. Disconnect
fences pending reads, preserves confirmed content with a warning and disables
live operations; local result Find still works. No new timer, provider call,
index, native document or persistence mechanism is introduced. See
[protocol](CONTRACTS.md#private-filtered-inbox-pages-v10-issue-91) and
[evidence limits](evidence/issue-91/README.md).

## Issue #93: active confirmed-routine projection

Private v11 adds one filtered read over the existing routine service and Harness.
The scanner separates physical catalog name from signed cursor identity; it
keeps legacy version-1 traversal while new version-2 cursors bind activeOnly and
the manifest key/high-water/position/expiry. Storage formats and scheduling are
unchanged. The Renderer page controller fences bounded page and occurrence reads
independently of proposal/editor/mutation state. Saved-ID navigation resets the
filter and validates the direct target; confirmed lifecycle replies refresh the
current first page. No new document, index, provider call, timer or runtime exists.
See [protocol](CONTRACTS.md#private-filtered-routine-pages-v11-issue-93) and
[validation limits](evidence/issue-93/README.md).

## Issue #97: exact task-detail lifecycle ownership

The existing Renderer task workspace composes a generation-fenced detail reader
and a window-only closure session. The session retains the original public
conversation/task/request binding through panel remount; saved Inbox destinations
remain separate from ordinary-chat selection. Closure replies are summaries, so
only a subsequent exact private detail read supplies the lifecycle/timestamp.
Accepted history pages own mutable summary metadata. A changed selected summary
invalidates older detail reads and refreshes full detail with retained stale
instructions. Page generations and per-origin closure versions fence history
replies; verified immutable attention status/reason/timestamp remain bound to the
original task across selection and panel remount. Open row lifecycle controls stay
unavailable after a closure ACK until authoritative state confirms closure.
Mutation outcome and refresh outcome have separate presentation and retry rules.
A narrowly scoped admission session preserves existing immutable reviewed payloads
and prevents overlapping confirmations across panel instances. None of these
controllers owns durable authority or automatically replays a mutation.

One Engine/Harness/SQLite and existing private v7 operations remain unchanged.
Stopped proof, related Actions, current grant review, fresh retry identities and
native capacity/accounting stay Engine-owned. [Acceptance and validation limits](evidence/issue-97/README.md)
include connected native, asynchronous Renderer and actual Electron source coverage.

## Issue #99: Main custody of confirmed manual admissions

A separate bounded private file retains confirmed manual-task review envelopes
before worker forwarding. It is transport custody alongside the chat journal,
not a scheduler or execution authority. Engine remains the sole SQLite owner.
Read-only immutable comparison uses existing permanent identities and native
snapshots under task admission serialization. Main independently guards retry,
acknowledgement and release; Renderer hydrates summaries/exact reviews without
history membership or changing ordinary selection. See the [v12 contract](CONTRACTS.md#private-task-confirmation-custody-v12-issue-99).


Explicit cleanup completion reaches the shared admission session through an
identity-fenced callback, independently of React subscriptions and panel lifetimes.
Only current view generations publish presentation state. Verified admission
remains a separate fact when local cleanup/discovery fails. A Main-only additive
v12 confirm reply distinguishes definite custody preflight refusal from uncertain
persistence/forwarding without changing the frozen v7 error set. Engine comparison
checks the bounded active manifest against absence and validates native owner/fork
metadata for both source and hidden task through disposable read-only views;
handles alone do not prove provenance.

## Exact Action navigation (Issue #103)

The Renderer root owns an ephemeral public conversation/proposal destination,
independent of ordinary chat selection. Reauthorized Inbox items and each committed
result's own recorded reference supply that full binding. One Action destination
validates the existing bounded conversation list and mounts the existing immutable
ActionReview. Source panels stay mounted/hidden/inert for Back-state preservation.
A window-only session shared with general review fences reads and retains pending,
unknown and validated ACK identity across view lifetimes; no mutation is replayed.
The existing private Engine decision/resume and publication lifecycle own authority.
Saved result task context can be revisited in either task workspace without
changing selected chat, and disappears on complete Renderer loss. No transport,
durable store, runtime or execution service is introduced.
[Evidence and validation limits](evidence/issue-103/README.md).

Exact Action root presentation and return focus now share `useActionNavigation`.
Inbox captures its source before asynchronous authorization clears detail; return
resolves a remounted item-bound control after render. A direct recorded-reference
request invalidates held saved navigation before root handoff. These Renderer
lifetimes add no transport operation, durable navigation state or execution owner.


Saved-target result opening captures the existing Renderer result-navigation
generation. A newer explicit selection or invalidation expires that deferred
opening before it can start a read; intentional new saved-target navigation
captures a fresh lifetime. This preserves the source report behind exact Action
review and adds no transport, durable state or Engine authority.


TaskWorkspace reports explicit detail/result navigation to the parent saved-item
fence before reading. Pending notification authorization and child selection thus
share retirement ordering before any saved task target can create a new result
lifetime. Pending-version tracking preserves idle confirmed Inbox state and permits
genuinely later saved navigation. No new process, protocol or durable state is added.


Accepted saved task navigation also carries an internal Renderer token separate
from its public conversation/task binding. Reaccepting the same pair refreshes
detail and the result-opening lifetime; history polls and ordinary rerenders do
not. Automatic result opening checks the current controller snapshot so a prior
ready detail from the same public pair cannot begin the new opening. This token
never enters private IPC, Engine state or durable storage.


Inbox disconnect suspension advances both saved-item and result-read generations
while leaving the current confirmed result state mounted. Pending content becomes
unavailable; obsolete replies cannot restore it. Replacement navigation and
unmount still clear selected answers. This retains local Find under the existing
freshness warning and disabled live controls without replay or durable caching.

## Committed-report presentation across ordinary Back (Issue #105)

The Renderer root holds separate window-only report presentation objects per
selected ordinary conversation and source panel. Skills forwards its task report
memory through the existing managers; ProactivePanel owns separate Inbox/Tasks
presentation, the active tab, consumed notification identity and saved-target
navigation generation. A confirmed TaskResult and exact Inbox binding can survive
ordinary Back together with Find visibility/query/occurrence and reader offsets.
This is presentation memory, independent of ordinary drafts/reference associations,
Main admission custody and Engine authority. Nothing is written to storage.

Panels unmount normally, disposing old read generations and stopping their timers.
Unresolved results become unavailable; late success/failure cannot alter a restored
view. Reopening the same scope uses confirmed presentation without another result
lookup or restored-focus request. New explicit selections and new saved-target
navigation clear it under existing identity fences. Complete Renderer loss starts
empty. See the [acceptance and validation map](evidence/issue-105/README.md).

A newly accepted saved-task handoff invalidates the selected ordinary conversation's
retained Skills report/Find presentation at the root, even when the public task
pair repeats. This makes the next Skills mount use the existing fresh exact-target
lookup instead of its Back-restoration path. Failed fresh lookup cannot fall back
to an unrelated cached report. Back alone does not invoke that handoff and retains
presentation. Existing authorization/lifetime fences still precede acceptance;
no IPC, ordinary draft/admission ownership or execution authority changes.

## Run now custody across complete app loss (Issue #119)

Main owns a separate bounded private Run now transport file alongside the existing
chat and manual-task custody. It retains only the immutable public routine/source/
revision/control tuple and Main-generated capture time, saving it before any v7
`routine_run_now` forward. This is transport evidence, not a scheduler or permission
source. Engine remains the only SQLite owner and current execution authority.

One additive worker read (v14 `run_now_compare`) directly validates the existing
deterministic control receipt, occurrence, frozen provenance and established B
task association. Worker arrival ordering includes Run now and this comparison, so
the comparison cannot pass an earlier accepted mutation after a lost reply. The
routine service's existing serialization owns the consistent read; there is no
catalog/history scan, second database or task refresh. Accepted proof returns the
original occurrence acknowledgement; verified absence has no execution effect.

The Renderer keeps a window recovery controller for discovery, explicit comparison
and conditional actions, while durable custody settlement is Main-owned and
survives unmount. Recovery shares one settlement record with the parent panel: an
authoritative removal settles its exactly matching registered operation (recording
removal even when none exists), and detail, comparison and retry publication are fenced
by that same record, so a reply held past removal cannot republish accepted proof,
stale detail or an acceptance callback, and any controller displaying that tuple drops
it. Removal focus is conditional on the initiator still owning focus. Accepted proof is copied into the
delivered #115 receipt session before cleanup, so failed removal retains verified
acceptance separately from uncertain local cleanup. Exact v13 status and the existing task/result/Back path
remain unchanged. Conditions/bounds are in the
[v14 contract](CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119).


## T-8 desktop presentation ownership

`apps/renderer/src/DesktopShell.tsx` composes the generated Nova Sidebar and
Resizable primitives. Zustand owns shell panel selection and bounded sidebar
width only; the persistent app-local Electron session retains the width through
Quit. Engine snapshots, conversation selection, drafts, committed reports and
operation/recovery identities keep their existing owners. The renderer writes no
Engine data into browser storage. Window and protocol registration share one
partition constant; sandbox, sender validation, permissions and network denial
remain intact. Exact task navigation without a report reveals its instructions
once inside its panel, using the existing focus-source guard. Reports retain their
own reading lifecycle. See the [acceptance/provenance record](evidence/t8-desktop-shell/README.md).


## T-9 conversation presentation ownership

The saved Transcript composes AI Elements Conversation/Message; its existing
Find, per-conversation offset and follow controller retains sole reading ownership
through the library's public scroller reference and target callback. Prompt Input
uses the existing controlled draft/admission handler, including native text paste,
length and composition/229 guards. No renderer model-request path is introduced:
AI SDK imports are types only. Activity's existing reducer/attachment projects into
library trace/status components, while committed answers remain in saved history.
The [source/evidence record](evidence/t9-conversation-components/README.md) maps
component provenance, retained behavior, exact dependencies and real Electron proof.


### T-10 owner-confirmation presentation

`OwnerConfirmation` composes generated AI Elements Confirmation and Nova Alert;
its native section retains the caller's accessible identity, keyboard handler and
ref. Existing callbacks use ConfirmationAction/Button directly so visibility restricted to approval requests cannot remove terminal or recovery
controls. Only presentation
status is mapped into the library; no AI SDK model execution or approval transport
is installed. Native file/routine/task/memory controllers remain authoritative.
See [provenance and acceptance evidence](evidence/t10-owner-confirmations/README.md).


### T-11 shared work-row presentation

WorkRow composes Nova Item slots around native li nodes, forwarding public hooks,
attributes and refs. Domain consumers retain list order, callbacks and state.
T-9 trace primitives and T-10 Confirmation remain nested presentation, with no
second execution or result-reading owner. Late exact-detail reveal consumes its
one-time request while respecting a focused parent control, avoiding layout-driven
scroll over that control. The [evidence record](evidence/issue-126/README.md)
binds current source, actual checks and matched native captures.


### Shared desktop feature surfaces (T-12)

Existing domain components compose Nova Item/WorkRow, form primitives and Switch.
One renderer feature stylesheet replaces memory/MCP-specific styles, and preserves
native input/select/disclosure semantics and all focus/scroll/controller ownership.
Memory authority maps to the canonical owner/learning text colors independently
of original source attribution. No Engine/IPC/DTO or persistence layer changes.
See the [T-12 implementation and verification map](evidence/t12-feature-surfaces/README.md).


### Durable manual pin order (T-13 / Issue #136)

The existing private v8 pin boundary now carries full-order/expected-revision
reorder. Engine atomically validates current membership and revision in the same
native Session document; manualOrder records explicit owner-selected order while
uninitialized order retains registry presentation. Existing set/unset, byte/sender
checks and ordinary conversation/admission state remain. Renderer captures one
operation, reconciles without replay and retries only that unchanged operation.
Dnd-kit owns gesture/accessibility/cancellation; confirmed data alone ranks DOM.
No Renderer storage, model capability or new host authority is added. Legacy
renderer CSS is retired into canonical/component owners. Scope rationale and
actual checks are in the [T-13 record](evidence/t13-pin-sorting/README.md).


### Complete renderer design coverage (T-14 / Issue #138)

The actual mounted feature inventory lives in [the design baseline](design/README.md#implemented-feature-inventory-t-14--issue-138).
Existing Nova controls now also compose shell reading tools, native task/routine
configuration and exact recovery inspectors. Shared feature-page form/inspector
rules supply presentation; domain controllers, direct native controls/refs and
state ownership remain. No transport, storage, runtime, navigation or security
boundary is changed. Existing native Checkbox/fieldset/details and exact operation
callbacks remain in place; compact local Find retains its separate geometry.
