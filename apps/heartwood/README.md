# Wivyn engine

Conversation project selection canonicalizes an existing directory and commits its registry metadata and Pi Durable `pi.agent.cwd` together. Project changes and clearing reject with `conversation_busy` while any admitted input remains pending. Admission and project mutations share a short queue through native submission; the pending check and cwd update use one transaction. Reconfiguration preserves cwd. Keyless reopen retains it; Tendril tools and Mien project instructions use the native execution environment. Branch names are read from Git on list reads and are not durable authority. Project history retains the existing private-transport requirement even after removal. See [conversation projects](../../docs/CONTRACTS.md#conversation-projects-wivyn-26-and-wivyn-41).

The Composer uses each native conversation's `pi.agent.model`, preserved across startup and extension reconfiguration. Configured `modelIds` share the existing gateway and Key. Removed selections fall back to the default. `composer.ts` projects active native context using the pinned runtime's usage calculation and message estimator, with the same head-marker rule as Pi Durable 1.2.0 compaction. See [Composer contracts](../../docs/CONTRACTS.md#composer-v18-wivyn-39).

## v2 home configuration

`core/model-settings.ts`, `file-skills.ts`, `vines.ts` and `plugins.ts` own the file-backed configuration path. Model changes reconfigure the live Harness; Graft reads current files; Vines replace the same registry; MCP tools are deferred through `tool_search`. These modules supersede the grant and skill-switch startup described in historical sections below. See [file formats and execution limits](../../docs/FILE-CONFIGURATION.md).

The private Desktop Engine owns the Pi Durable Harness, explicit OpenAI-compatible provider, app admission document, and SQLite. `server.ts` permits unauthenticated loopback diagnostics only for never-workspace/never-memory databases; `agent.ts` translates durable state into app contracts and `transcript.ts` projects a conversation's Rings into [Transcript v2](../../docs/CONTRACTS.md#transcript-v2-wivyn-36); `provider.ts` validates engine-only environment settings. `workspace-tools.ts` registers only the three approved read tools when `WIVYN_ALLOWED_WORKSPACE` is explicitly set. No built-in CodingTools bundle is installed.

Without a workspace grant, use root `pnpm dev`, or after a build run `node --env-file-if-exists=.env apps/heartwood/dist/main.js` from the repository root. See the [root README](../../README.md) for provider setup, storage ownership, stale-lock recovery, and restart reproduction. The data path defaults to the current working directory's `data/`; set `WIVYN_DATA_DIRECTORY` explicitly when invoking from another directory.

[Contracts](../../docs/CONTRACTS.md) defines health, durable submission, and full snapshot polling. Service availability and model readiness are separate. Missing configuration leaves history readable and pending work paused. Provider failures map to a fixed code; runtime reports are suppressed to avoid logging prompts or provider errors.

`pnpm test` exercises the real Harness and SQLite against a deterministic local chat-completions HTTP endpoint. `pnpm smoke` exercises HTTP security and validation without provider access. Dependencies are pinned to Pi Durable, Pi AI, and Chord 1.2.0. Verify installed APIs before upgrades; the upstream runtime is experimental. SQLite's experimental warning in Node 22 is expected.

The gateway adapter uses conservative text-only settings (32,768 context tokens, 4,096 output tokens, reasoning disabled). Zero cost metadata is a placeholder, not a pricing assertion. It does not query provider capabilities; choose a compatible model.

## Electron private entry

`src/desktop.ts` is the built ESM utility-process entrypoint. It calls the same `openAgent` as HTTP, accepts strict versioned message-port DTOs, returns fixed safe errors, and closes the actual Harness before exiting. It starts no HTTP listener. Main selects an app-local private data directory; Engine alone loads `.env`, owns credentials and writes SQLite. Actual Electron tests exercise this path on the pinned embedded Node version, including graceful termination during unfinished model work. See [desktop host](../desktop/README.md).

## Read-only Agent tools

See [setup and provider consent](../../README.md#authorize-a-read-only-workspace-issue-19), [policy and limitations](../../docs/SECURITY.md), and installed API / recovery evidence. Registration uses installed 1.2.0 `defineTool`, TypeBox schemas via Pi AI `Type`, `defineExtension`, `section`, `createRegistry().install`, and `root.configure`. Every tool is `replay: "safe"`, `callers: ["model"]`; the implementation performs current process-local policy checks on each attempt. No environment adapter granting ambient filesystem or shell access is provided. The separate `wivyn.workspace-grant` versioned app document binds a database to one canonical workspace identity; upstream SQLite schema is unchanged.

Run `pnpm exec tsx --conditions=development --test apps/heartwood/src/workspace-tools.test.ts` from root. The local HTTP provider emits actual streamed function calls; the real Harness validates and executes tools. Test-only `afterTool` interception holds the genuine result before settlement to exercise native ToolTask recovery; it never replaces tool execution. The subprocess fixture is excluded from production builds. Existing keyless chat and public snapshot contracts are unchanged; no raw tool records or absolute workspace paths are exposed to renderer snapshots.

## HTTP mode restriction (PR #20 security review)

The HTTP adapter has no client authentication; Host/Origin validation is browser/host filtering, not caller identity. A configured workspace fails HTTP startup before any SQLite open, admission reconciliation, provider work or listener creation. The Engine also checks the durable workspace binding before scheduling recovery, so removing the environment grant cannot expose retained file-derived history over HTTP. Any Harness opened to inspect that marker is closed and its lock released on rejection. Supplying an already opened private Agent to `startEngine` also closes it and rejects before creating a listener. Only a positively non-private Agent is accepted by this adapter.

Use Electron's `utilityProcess` + validated private IPC for granted workspaces or their history. No new HTTP auth token/configuration or public tool endpoint is introduced. Never-granted no-workspace HTTP smoke and diagnostic behavior is unchanged; do not use that unauthenticated mode for private conversations.

## Durable conversations (Issue #21)

`agent.ts` owns a session-scoped `wivyn.conversations` v1 index mapping public UUIDs to native numeric IDs. Root remains the first real conversation with its unchanged `wivyn.admissions` v1 ledger. Additional chats are native ownerless conversations, initialized and indexed in the creation commit. Startup verifies mappings/ledgers, configures all handles, then reconciles every conversation before native scheduling. Archives are reversible metadata; pending work still recovers and existing admissions remain retryable. New archived inputs fail explicitly.

Desktop v2 operations manage the list and scoped snapshots; v1 HTTP stays root-only. The workspace marker remains database-wide on root; every new conversation has the current workspace tools plus private read-only memory tools. No per-chat Harness/database, raw SQL mutation, alternate runtime or new dependency. See [contracts](../../docs/CONTRACTS.md) and upgrade/recovery tests. Historical `fixtures/legacy-agent.ts` generates genuine pre-change upgrade data and is excluded from production builds.

Creation is idempotent by public UUID: the Engine serializes lookup/create operations, returns existing metadata on a duplicate identity, and preserves this behavior across restart. The native creation commit still initializes ledger plus registry mapping atomically.


## Manual Session memory (Issue #27)

Private mode binds the existing Session store once to the Harness and installs `wivyn.memory` read tools in every user conversation alongside current workspace tools. Management CRUD works keyless via strict private v3 operations; optional provenance is verified against registered user chats. HTTP mode installs no memory tools and rejects sticky ever-memory storage before recovery; supplied-Agent/listener checks stay dynamic after first save and final deletion. HTTP-tagged admissions and manual memory creates share a short Engine queue covering the privacy check through both app reservation and native submit. A first save cannot race an in-flight POST into private history; model completion and private submissions stay outside this queue. The domain schemas are shared contracts, with storage/errors remaining Engine-only. See [memory architecture](../../docs/ARCHITECTURE.md#p1-002d-native-session-memory-integration), [privacy](../../docs/SECURITY.md), and integration evidence.


Issue #36 registers the private task-only automatic extension before Harness open and connects B extraction/checkpoints to C planning and A atomic writes. Completion cursors initialize before recovery, and request-origin family documents preserve v1 admissions while excluding HTTP/unknown sources. Final native memory/receipt/task commits share the existing HTTP admission coordinator. See [automatic architecture](../../docs/ARCHITECTURE.md#p1-003d-native-automatic-memory) and connected evidence.


## Personal Agent capabilities (P1-004D)

Private startup also wires bounded Actions, Skills and Activity into this same Harness. `WIVYN_SKILLS_DIRECTORY` selects an explicit local Skills root disjoint from Engine data and workspace; discovery/settings work keyless. `propose_text_action` is available only with the existing workspace grant and resolves the verified conversation on every native invocation. Owner decisions arrive only through strict private v5 IPC; Engine executes the reviewed durable-intent service and reconciles pending intents before resume. Activity observes native watch/state through one bounded mailbox attachment. Skills metadata/history has a sticky HTTP privacy marker even after configuration removal. See [lifecycle](../../docs/ARCHITECTURE.md#p1-004d-lifecycle-and-capabilities), [security](../../docs/SECURITY.md#p1-004d-skills-actions-and-activity) and evidence.


## MCP dependency preflight (historical Stage 0, merged PR #59)

`@modelcontextprotocol/client` remains pinned to 2.3.1. Stage 0 initially
used it only for compatibility tests; merged PR #61 now imports the SDK through
the opt-in production MCP service described below. The synthetic `src/mcp-sdk-preflight.test.ts` checks modern stdio,
AJV and coexistence with Pi Durable 1.2.0; a Desktop test repeats it inside
Electron's utilityProcess. See preflight evidence and required B/D notes.


## P1-005D execution integration

One Pi Durable 1.2.0 Harness owns the private SQLite database and native task scheduling. `agent.ts` binds conversations, memory, Skills, Actions, Web, MCP, Tasks and Activity; `desktop.ts` starts only the validated private worker service. HTTP is a legacy non-private diagnostic and rejects sticky private history before recovery.

Web defaults off. Trusted startup variables `WIVYN_WEB_ENABLED=1`, `WIVYN_WEB_PROVIDER=brave` and `WIVYN_WEB_API_KEY` install the selected provider/tools after restart. Private controls then persist enable/revoke decisions; revocation never erases retained content. Missing provider configuration fails closed. Page-fetch protections remain in [Web](src/web/README.md).

`WIVYN_MCP_SERVERS` is an Engine-only JSON array of fixed local configs (`id`, `label`, absolute `executable`, fixed `args`, canonical `cwd`, optional explicit LANG/LC_ALL/TZ `env`). No automatic install/spawn/reconnect exists. The owner separately enables a server, Connects and attests each tool read-only in Desktop. Trusted processes are not OS-sandboxed; attestation is not proof of harmlessness. Missing optional executable identity never denies unrelated chat boot. Settings/history remain sticky after configuration removal.

[Tasks](src/tasks/README.md) are independent hidden native conversations with verified originating chat and immutable capability ceilings. Startup reconciliation/quarantine precedes any global progress, including automatic memory. Task MCP discovery skips servers without any current exact snapshotted tool grant before sending `tools/list`, then filters returned descriptions/schemas against those same identities; ordinary private chat discovery uses current grants. Guarded ordinary chat dispatch validates its registry/ledger before task lookup, preserving absent task history. Task tool dispatch rechecks current permission/status; exact owner Actions approve publication. No second scheduler, daemon or database exists.

Use root verification scripts and [isolated Electron E2E](../../docs/E2E.md); P1-005D evidence records original review-branch results and limits; integration is merged via PR #61. Test-only `fixtures/desktop-execution.ts` compiles separately and is absent from production entrypoint imports.


## P1-006 Stage 0

`src/proactive-contracts/` contains Engine-only ports and synthetic compatibility
proofs, excluded from production entrypoints. Pi packages remain 1.2.0; Temporal
polyfill 0.5.1 is pinned for A's date calculations and tested inside Electron.
That historical checkpoint activated no production service. D now binds the modules below. See [frozen ports/semantics](../../docs/P1-006-CONTRACT.md)
and evidence.


## P1-006D production composition

`agent.ts` installs all gates before paused recovery and binds the existing [Routines](src/routines/README.md), [Task lifecycle](src/tasks/README.md) and [Inbox](src/inbox/README.md) services on the same Harness. B is the only task writer after atomic legacy upgrade. A verifyAndBind and B native admission are one transaction; start follows commit and stable recovery handles lost ACK/start. A bounded one-second wake performs deadlines → A → B recover → C without a Renderer. `delivery.ts` commits a recoverable merged B/Action journal in native Session families.

`provider.ts` gates every physical injected fetch, including SDK retries; generation signal attribution separates ordinary/automatic/task contexts. Actual guarded ToolTask execute reserves with native task ID and argument hash. Current fingerprints/deadline/status are checked before every task send/implementation; failures persist quarantine. Strict v7 uses `proactive.ts`; Main-only settings/notification adapters use separate validated host envelopes. Result references remain ordinary owner-journaled admissions with excluded automatic-memory/proposal provenance.

Close seals new work, stops wakes, disposes B deadlines, joins queues/Actions/MCP/Harness and only then releases the owner lock. Proposal/Inbox/delivery/settings stores extend sticky HTTP exclusion, including supplied-Agent races. Empty reads remain marker-free. Connected production and actual Electron evidence is authoritative for this integration branch; native OS delivery and power-loss recovery are not certified.


PR #72 review follow-up separates completed global bootstrap from per-task
readiness: quarantined old work cannot disable future B recovery/C delivery.
Dispatch captures a seal epoch before awaits and rechecks it after budget commit;
provider fetch also runs a synchronous final check. Reservations remain charged
when seal/cancellation prevents invocation. See regressions.

## Conversation pins (Issue #83)

`conversation-pins.ts` stores revision, up to 32 unique public chat UUIDs and an
optional literal-true owner-selected manual-order marker
in the existing Harness's native `wivyn.conversation-pins` v1 Session document.
Read defaults stay marker-free. Desired-state writes atomically validate ordinary
registry membership, saved state and capacity; repeats retain their revision.
Archive and admissions are independent. Read/write serialization makes a read
after a lost mutation reply authoritative. Corrupt pins remain preserved and
unavailable while ordinary valid chat opens normally. Shutdown drains admitted
pin operations before native close.

`conversation-pins-service.ts` supplies bounded strict private v8 read/set/reorder replies;
there is no model tool, HTTP route, provider request or renderer storage. Keyless
management uses the same native commits. Native regressions are automatically
discovered in `src/conversation-pins*.test.ts`, with legacy/running-work assertions
in `src/conversations.test.ts`. See the [contract](../../docs/CONTRACTS.md#private-conversation-pins-v8-issue-83)
and actual local checks and unexecuted runtime coverage.

## Issue #89: owner instruction inspection

The private worker handles strict v9 `skill_instructions_get` through
`skill-inspection-service.ts`. `agent.capabilities.readSkill(id)` requires private
transport and delegates directly to the existing configured loader. Native
Session settings continue to own enablement; the loader owns current identity,
path, text and size checks. Worker replies use the canonical instruction DTO,
validate enabled/exact ID and the complete envelope budget, and collapse loader
failures to fixed `skill_unavailable` without OS diagnostics. Missing runtime
uses `runtime_unavailable`. Reads run independently of chat admission/model work
and participate in the existing shutdown drain.

There is no new model tool, loader, SQL/document/runtime or HTTP endpoint. Sticky
Skills history remains private after disablement/configuration removal. Connected
native/message-port tests cover keyless reopen, read-only chat/settings/task
semantics, replacement/disabled IDs, actual text/settings failures and HTTP
exclusion. See [contract](../../docs/CONTRACTS.md#private-skill-instruction-inspection-v9-issue-89)
and execution limits.

## Filtered Inbox reads (Issue #91)

`inbox-filter-service.ts` delegates private v10 `inbox_page_filtered` to the existing
Inbox's bounded `filteredPage`. It checks the private read boundary, validates the
complete reply and maps failures to existing safe proactive codes. The worker
uses the existing shutdown drain, 4,096-byte request and 4,000,000-byte reply caps.
Read/hidden state remains in existing native rows; no write, wake, model/tool call,
new document or HTTP operation is added. Legacy v7 pages/cursors remain supported.
Connected message-port tests use real native task delivery and keyless reopen;
the evidence record distinguishes authored
coverage from locally executed checks.

## Filtered confirmed-routine history (Issue #93)

`routine-filter-service.ts` handles private v11 `routine_page_filtered` by checking
private read access and delegating to the existing routine service's
`routinesFiltered`. It validates the full reply and maps errors to fixed proactive
codes. The shared catalog scanner reads at most the requested 1–32 positions;
filtering never fills from subsequent pages. Native storage, scheduler, proposal
and lifecycle authority are unchanged. V7 routine/proposal/occurrence pages remain
compatible; empty reads remain marker-free. See [routine semantics](src/routines/README.md#active-only-history-issue-93)
and evidence limits.

Issue #99 adds strict private v12 `task_admission_compare`, dispatched through
`task-confirmation-service.ts` under the same worker arrival ordering as v7 manual
admissions. Comparison is a direct read-only immutable review check on the task
lifecycle queue; it does not use task-detail refresh or wake execution. All old
versions retain their formats. Main's separate transport file never owns native
execution or SQLite. [Contract and bounds](../../docs/CONTRACTS.md#private-task-confirmation-custody-v12-issue-99)
and authored/actually executed coverage.


Native provenance accepts the pinned view's omitted optional owner/parent fields
as absence, as well as explicit null, while rejecting present ownership/fork data
and mismatched or missing conversation identity. A default-discovered mock-view
unit test exercises interpretation, context forwarding and disposal. Connected
native corruption fixtures create task-owned conversations while a separate real
generation is held active; completed native output supplies the fork fixture.
Validation correction and limits
distinguish these authored native tests from locally executed mock-view coverage.

Issue #103 extends the connected native proactive regression to create multiple
real task-origin Action proposals in B, compare committed references and saved
Inbox reauthorization, reject a foreign A decision, explicitly deny/publish exact
proposals, and reopen original previews/results/flags/outcomes keyless. Engine
product code and authority stay unchanged. The Renderer exact destination uses
existing bounded Action list, decision and resume operations. Authored evidence
and host-owned execution limits.


Issue #107's conversation-preservation diagnostic in `src/conversations.test.ts`
retains A's original pending journal while withholding only its client admission
reply, commits B independently, then requires two configured close/reopen cycles
to release the Engine lock without chat replay. Exact public requests/answers
survive; subsequent keyless inspection and close add no provider sends. Default
automatic memory remains enabled. This native test passes locally; it does not
reproduce the separately supplied Electron fixture teardown timeout or test Main's
lost IPC reply. See the current evidence and host limits.

## Exact occurrence inspection (Issue #115)

Private v13 `occurrence-get-service.ts` checks read access and delegates to the
routine service's direct `occurrence` method. Shared read-only source authorization
uses registry/native metadata/ledger, with disposal and omitted/null owner/parent
semantics. Routine/occurrence native schemas retain key/frozen-source validation;
historical revision/end/archive and current execution permission removal do not
prevent authorized inspection. At most 8 snapshot/view reads plus 1 native handle
lookup are allowed (current success: five reads). No commit, marker creation,
reconciliation, task refresh, wake or execution occurs. Worker validates strict
4,096-byte complete envelopes and drains the read before shutdown. See
[contract](../../docs/CONTRACTS.md#private-exact-routine-occurrence-v13-issue-115) and
actual offline checks/pending host evidence.

## Run now custody comparison (Issue #119)

`run-now-compare-service.ts` validates strict v14 envelopes, private access and the
routine service's direct `compareRunNow` read before replying. Worker receipt order
covers Run now and comparison; `desktop.ts` drains both with existing private
operations. The read checks the ordinary source registry/native ownerless-unforked
metadata/matching ledger plus directly keyed control, occurrence and established B
task associations. It performs no task refresh, commit, wake or dispatch and is
bounded to 12 reads plus one handle lookup. Main retains the separate transport
file and conditional actions. See the [v14 contract](../../docs/CONTRACTS.md#private-run-now-custody-and-exact-comparison-v14-issue-119).


T-13 / Issue #136 adds atomic full-membership reorder under the expected revision.
A stale revision/member set rejects without mutation; already-confirmed desired
manual order is idempotent. Default registry-order presentation remains until the
owner first reorders. Existing set/unset, corruption and private-only guards remain.
See the T-13 acceptance record.
