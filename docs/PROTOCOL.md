# Protocol

Every boundary is a zod schema in [`@wivyn/protocol`](../packages/protocol/README.md). Schemas are authoritative; this page explains them.

## The channel (WIVYN-92)

The app starts the core as a child process and talks to it over its stdin and stdout, one JSON object per line ([envelope.ts](../packages/protocol/src/wire/envelope.ts)):

```text
app → core stdin    {"id":"<uuid>","module":"conversations","method":"list","input":{}}
core stdout → app   {"id":"<uuid>","ok":true,"value":{...}}      a reply, exactly one per call
core stdout → app   {"id":"<uuid>","ok":false,"code":"unknown_module"}
core stdout → app   {"module":"conversations","event":"changed","payload":{...}}   an event, any time
core stderr         logs only; never parsed
```

Calls run concurrently; replies come back in the order they finish, matched by `id`. Calls that arrive while the core is still opening wait for it. Closing the core's stdin closes the core: running calls finish, the modules stop, the data-directory lock is released and the process exits 0. SIGINT, SIGTERM and SIGHUP close it the same way.

Module names match `^[a-z][a-z0-9-]{0,39}$`, method and event names `^[a-z][A-Za-z0-9]{0,63}$`, failure codes `^[a-z][a-z0-9_]{0,63}$`. A failure crosses the channel only as its code; messages and stacks stay in the process that raised them. A call line is at most `WIRE_LIMITS.callBytes` (about 19 MB, enough for a message with four images), a reply at most 16,000,000 bytes, an event at most 1,000,000 bytes; an event over its limit is dropped and the app re-reads.

Channel failures: `invalid_call` (a line that is not a well-formed call but names its `id`; one without an `id` is logged and dropped), `call_too_large`, `unknown_module`, `unknown_method`, `invalid_input`, `invalid_output`, `reply_too_large`, `module_failed` (an unexpected exception), `runtime_unavailable` (the runtime failed to open, or the core is closing). Each method adds its own codes below.

A built-in module's methods and events are declared once in `packages/protocol/src/modules/<name>.ts` (or `<name>/index.ts` for `conversations`) with `defineContract`. A core module serves its contract as a method table with `serve(contract, handlers)`, while `@wivyn/protocol` also declares the `desktop` contract (currently unused on the wire, as `apps/macos` handles panels and links natively via AppKit/SwiftUI); the runtime checks every call against the named module's table (`unknown_module`, `unknown_method`, `invalid_input`, `invalid_output`). `createClient(contract, transport)` gives typed calls that validate the input before sending and the reply before returning it; `readEvent` narrows an event to one of a contract's events. The core's tests use a client for every contract the protocol exports, under its export name; the native app uses Swift types generated from the same schemas (`pnpm swift`, [apps/macos](../apps/macos/README.md)).

`models.readiness({})` answers `ready`, `not_configured`, `misconfigured` or `unavailable` (the Harness has closed); the app polls it to tell a missing model from a lost core. `mcp.list({})` lists the servers as `{ name, description, status: 'connected' | 'failed', tools?, error? }`. `conversations.list({})` also names the conversations that are `working`: those with a live run of their own or of a subagent's, read from Pi Durable's task graph. Each one that starts or stops working sends `changed`.

| Module | Served by | Methods | Events |
| --- | --- | --- | --- |
| `conversations` | The core | `list`, `select`, `create`, `project`, `update`, `snapshot`, `submit`, `cancel` | `changed`, `projectsChanged` |
| `models` | The core | `readiness`, `settings`, `save`, `discover`, `test`, `composer`, `choose`, `thinking` | |
| `pins` | The core | `read`, `set`, `reorder` | |
| `activity` | The core | `attach`, `poll`, `detach` | |
| `notifications` | The core | | `posted` |
| `ask` | The core | `answer` | |
| `skills` | The core | `list`, `read` | |
| `mcp` | The core | `list`, `save`, `remove` | |
| `web` | The core | `settings`, `save` | |
| `memory` | The core | `search`, `nodes`, `node`, `revise`, `forget` | `changed` |
| `todo` | The core | `read` | `changed` |
| `plan` | The core | `read`, `set` | `changed` |
| `changes` | The core | `list` | `changed` |
| `rewind` | The core | `preview`, `apply` | |
| `processes` | The core | `list`, `output`, `kill` | `changed`, `output` |
| `tools` | The core | `files` | |
| `desktop` | The app | `chooseDirectory`, `openLink` | |

## Conversations

`list({})` returns `{ conversations, selectedConversationId, working, projects }`: every registered conversation in stable creation order, including archived ones, and the one the owner last selected (null when none, or when the saved one is no longer registered). Metadata is `{ conversationId, title, createdAt, updatedAt, archived, project }`; titles trim to 1–100 characters. No native ID, tool record or provider setting appears. `select({ conversationId })` saves the selection in the core (`unknown_conversation` if unregistered); a window opens on it.

`create({ conversationId, cwd? })` takes a caller-chosen UUID and is idempotent: the core serializes creation and returns the existing metadata for that UUID, including after reopen, without allocating another native conversation. An optional cwd is canonicalized and committed with native `pi.agent.cwd` during creation, so the first turn uses that folder. An idempotent retry returns the existing conversation, even if a different cwd is supplied. The app keeps a creation UUID through an ambiguous reply and reuses it on retry. `update` renames (`{ action: 'rename', conversationId, title }`), archives or restores (`{ action: 'archive', conversationId, archived }`) or binds a project (below). The `changed` event (`{ conversationId }`) follows a creation, an update, an admitted message and an automatic title, so the app re-reads the list at once instead of waiting for its next poll.

`submit(submission)` admits a message: `{ schemaVersion: 1, requestId, conversationId, message, images?, files? }`, the message trimmed to 0–4000 characters, with at least one of `message`, `images` or `files` non-empty. `images` are what the message shows the model: 1–4 (`IMAGE_LIMITS.count`) of `{ mediaType, data }`, PNG, JPEG, GIF or WebP as base64 of at most 4,500,000 characters each; the app fits a pasted or attached image within 2000 pixels a side first. `files` are 1–10 (`FILE_ATTACHMENT_LIMITS.count`) non-image file or directory paths attached on the composer (project-relative inside the bound project, canonical absolute otherwise, up to 4,096 characters without control characters). The reply means durable admission only; answers arrive through the snapshot. Admission is idempotent by request ID within a conversation: an identical retry converges on the one admitted turn, including after restart, and the same ID with different text, image count or attached file paths is `request_id_conflict`. Other refusals are `agent_not_configured`, `conversation_archived`, `unknown_conversation` and `images_not_supported` (images for a model that does not see them), all decided before anything is saved.

The ledger keeps the text, image count and attached file paths. A message's images wait in a file under `<dataDirectory>/modules/conversations/waiting` from admission until the model has the message, so a start after a crash in between still sends them, and are deleted then. What the model reads of a message is its typed text first (omitted when empty on an attachment-only send so providers receive no empty text block), then its images, then what the running modules add at the `conversations.input` point (explicit `files` and `@`-mentioned files, deduplicated by resolved path, from Tools); the snapshot's owner message keeps the text as typed, counts the images as `images` and lists explicit attachments as `files`, and memory reads only the typed text. When a reply is lost (`runtime_unavailable`), the app reads the snapshot: a saved turn with that request ID settles it, otherwise the draft stays locked and the owner may resend it unchanged, which cannot duplicate it. The app keeps unsent drafts only while the session is open.

## Files to mention (WIVYN-73)

`tools.files({ conversationId, query })` returns `{ root, files }`: the conversation project's files for the owner to mention as `@path`, relative to `root`, at most 50 (`FILE_SEARCH_LIMITS`), best match first. A match has the query's characters in order; those in the file's name, at a word's start and in a row count most, and an empty query returns the shallowest paths. In a Git project the files are Git's, tracked and untracked without the ignored, listed again at most every 10 seconds. A conversation without a project has `root: null` and no files. `unknown_conversation` otherwise.

A mention is `@` and what follows up to a space or the next `@`; an `@` right after a Latin letter, a digit or `_.+-` is an email address. On admission Tools resolves each mention against the conversation's directory, trying the whole text and then each part before a punctuation mark, so `@notes.md，看看` mentions `notes.md`. A text file of at most 100 KB goes to the model whole as `<file path="…">…</file>`, at most ten files and 250 KB a message; a larger or binary file goes as a note to read it with the tools. A mention that is not a file stays plain text.

## Conversation projects (WIVYN-26 and WIVYN-41)

`ConversationMetadata.project` is `null | { cwd: string, branch: string | null }`. Legacy absent values parse as null. The cwd is an absolute existing directory, canonicalised by the core. Branch is current display metadata from `git symbolic-ref`, or null for non-repositories, detached HEAD, or unavailable Git.

Binding a project opens the macOS folder picker natively in the app (`NSOpenPanel`) and calls `conversations.update({ action: 'project', conversationId, cwd })` (`cwd: null` removes the binding). The core resolves the path to a canonical existing directory and refuses anything else.

The core commits project metadata and native `pi.agent.cwd` atomically in the existing Harness. Missing projects run in the owner's home directory. Existing conversations remain compatible, reconfiguration preserves cwd, and the core exposes no diagnostic HTTP listener. Pi Durable resolves cwd at each tool use. Project selection and clearing therefore reject with `conversation_busy` while any admitted input is pending. A short core queue serializes admission through native submit with project mutation, whose pending check and cwd commit share one transaction. Header and Composer controls disable project changes during active or unresolved turns. Relative answer links resolve against the shown conversation's cwd; tilde paths remain home-relative.

The native sidebar (WIVYN-97) has 项目 and 最近. Projects are keyed by canonical full cwd, with the basename as their label and the full path as a tooltip. An expanded project shows its five most recently updated live conversations, with `还有 N 段` / `收起` for the rest. 最近 shows live conversations not under any listed project, with conversation pins first. There is no archive section; title/project-folder search still includes archived conversations and offers 取消归档.

`list.projects` contains `{ cwd, pinned, lastUsedAt }` entries, pinned first, then most recently used. `project({ action: 'add', cwd })` validates and canonicalizes an existing folder; `project({ action: 'remove', cwd })` hides its sidebar entry without deleting files, changing conversation bindings or archiving history; `project({ action: 'pin', cwd, pinned })` changes its pin. Each returns the visible project list and emits `projectsChanged({})`. The core atomically saves `~/.wivyn/projects.json` (mode 0600), discovers existing conversation bindings, and retains hidden entries to prevent rediscovery after removal. Re-adding a folder restores it. Empty projects survive restart. Selecting a conversation updates its visible project's last-used time and emits `projectsChanged`; background updates and renames leave project order alone. Expanded folders are app preferences, kept separately from core data.

## Transcript v2 (WIVYN-36)

The snapshot (`SnapshotSchema`, `schemaVersion: 2`, defined in [transcript.ts](../packages/protocol/src/modules/conversations/transcript.ts)) is the core's projection of a conversation's database: fork-aware Pi Durable history plus the live `pi.live` document. `conversations.snapshot({ conversationId, page? })` returns it, together with `progress` (`{ durable: false, observedAt, agent, state: 'idle' | 'working' | 'awaiting_configuration' | 'unavailable' }`).

- `turns`: the whole admission ledger in order, one `{ requestId, message, images?, files?, status }` per request, `status` one of `pending`, `answered`, `failed`, `cancelled`. The composer reads only this to decide a lost send or stop; it asks for `page: { limit: 0 }`.
- `items`: one page of the ordered transcript. Every item has `seq` (its position in the whole projection), `requestId` (null when the entry belongs to no admitted request) and `live`. Types: `message` (`role` `owner` or `wivyn`, `text`, `images?`, `files?`), `reasoning` (`text`), `tool` (`callId`, `name`, `arguments`, `status` `pending`/`running`/`done`/`error`, `output` text, `truncated`, `details`, `contentType`), `error` (`code: "provider_failed"`, after a failed turn's items) and `partial` (text committed before the owner stopped the turn).
- `contentType` is decided by the core from the tool's own metadata, never its name: `terminal` when the tool declares `content: 'terminal'` (`bash`), `diff` when `details` carries a `diff` string (`edit`, `write`), `file` when it declares `content: 'file'` (`read`), `search` when it declares `content: 'search'` (`find`, `grep`), otherwise `json` when the output parses as a JSON object or array, else `text`. Every tool call, `ask_owner` included, is a `tool` item; the app may show a tool its own way through a module's tool view.
- Live items come from the in-flight generation and running tool slots; the next read may replace them. Committed items never change `seq`, except that a tool item's status, output and details fill in when its result commits.
- Paging: without `before`, the newest `limit` items (default 100, at most 200); with `before`, the `limit` items just before that `seq`. `page.before` is the cursor for the next older page, or null at the first item. Each text field and every string inside `arguments`/`details` is capped at 65,536 characters.

Each read projects the whole history; caching the committed projection is a follow-up if long conversations make polling slow.

## Stopping a turn (WIVYN-17)

`conversations.cancel({conversationId, requestId})` cancels a conversation's outstanding generation and returns `{ requestId, outcome }`. Stopping is conversation-scoped, matching what the runtime can actually abort: the live turn is aborted through Pi Durable and every queued, not-yet-started input of the same conversation is withdrawn. Cancelling never retracts saved messages; each affected request settles durably as `unanswered` with reason `aborted`, which the snapshot reports as `{status: "cancelled", partial}`. Cancel replies carry status only (`pending`/`answered`/`failed`/`cancelled`) — partial text and answers travel through the snapshot, never through the cancel reply.

Cancel is idempotent by request ID: an already-settled request returns its current terminal status without native work, an unknown conversation is `unknown_conversation`, a request outside the admission ledger is `unknown_request`, and an unconfigured or closing runtime returns `agent_not_configured` or `runtime_unavailable`. A lost cancel leaves the turn running and can simply be repeated. The request stays unsettled only for work the abort cannot reach (task-owned reference requests), and the app then keeps verifying by request ID. Calls run concurrently, so an abort that waits for idle never stalls admission.

## Activity

The `activity` module follows one conversation's live work. A window attaches to the conversation it shows; attaching again replaces that window's previous stream.

| Method | Input | Output |
| --- | --- | --- |
| `attach` | `{ conversationId }` | `{ streamId }`; no events before this reply |
| `poll` | `{ streamId }` | At most eight validated ActivityEvents; `unknown_stream` once detached |
| `detach` | `{ streamId }` | null after watch cleanup |

The attach handshake pins stream identity before the first poll. Events carry the public conversation UUID, stream UUID, snapshot generation and a monotonic sequence; sequence 1 is an authoritative snapshot and later events are complete bounded projections. Tool names pass through when they are well-formed identifiers (`^[A-Za-z][A-Za-z0-9_-]{0,63}$`) and become `tool` otherwise, so any module's tool shows by name. No arguments, tool output, reasoning, prompts, native IDs or diagnostics are serialized. Every provider and web-search key in effect (saved in `config.json` or `web.json`, or from `WIVYN_MODEL_API_KEY` / `WIVYN_WEB_API_KEY`, refreshed when Settings saves new ones) and obvious path, URL or key patterns are redacted from visible text. Watch overflow, transport failure and gaps require a fresh attachment, never invented replay.

## Pins (Issue #83)

The `pins` module has `read({})`, `set({conversationId, pinned})` and
`reorder({expectedRevision, conversationIds})` (T-13 / Issue #136). `set` takes a
public UUID and a boolean desired state; there is no toggle. `reorder` requires a
safe expected revision and a unique full order of the current pinned UUIDs; it
cannot add or remove pins. Each returns `{revision, conversationIds, manualOrder?}`.
The optional literal-true marker records an explicit owner-selected ordering
mode. Absence means the existing registry-order presentation remains authoritative.
The revision is a nonnegative safe integer; the UUID array is unique and bounded
to 32. Failures are `unknown_conversation`, `capacity`, `pins_conflict`,
`pins_unavailable` or `runtime_unavailable`. Pins have no model operation.

The core's version-1 native Session document `wivyn.conversation-pins` is the
only authority. An absent document reads as revision zero and no pins without
creating a document. A write checks the ordinary conversation registry and
validates all saved pins in the native transaction. Unknown UUIDs, hidden task
identities, corrupt/duplicate/unregistered saved pins and extra fields reject;
corrupt state is preserved and does not disable valid chat. At 32 pins a new pin
returns `capacity` without changing state; unpin and same-desired-state retries
remain possible. A real change increments revision once; a repeated desired
state returns the current revision. Registry/admission documents, timestamps,
archive flags, messages and native/public mappings keep their existing formats.

Pin reads and writes share a short core queue. A reconciliation read issued
after a mutation reply or timeout waits for earlier mutation processing. Client
mutation epochs, read ordering and revisions fence stale replies. Presentation uses
only confirmed state: pinned rows first and original registry order inside each
set until an explicit reorder selects manual order. Manual pins use the confirmed
UUID sequence; unpinned rows keep registry order. The title filter runs afterwards. Current metadata, selection fallback,
and history lookup still use the original full list. Archive is
independent and Restore remains necessary before new messages.

Reorder uses the same core queue and one native transaction. Expected revision
and complete current membership must match, otherwise `pins_conflict` leaves the
document unchanged. A repeat of the already-confirmed manual order returns current
state without another revision, allowing lost-ACK reconciliation. Set/unset keep
existing semantics; in manual mode a newly pinned UUID appends and unpin removes
only that UUID. Filtered drags replace visible slots in the complete order, leaving
hidden pins in their current slots. No provider, model tool or separate app
storage is added.

An uncertain reorder captures the complete original operation. A fresh read can
confirm it, authorize only an explicit original retry at the unchanged revision,
or retire it with a safe changed-pins explanation. Saving/unavailable/uncertain
operations serialize with regular set/unset. No automatic mutation replay or
revision rebasing occurs; only confirmed core state ranks the actual rows.

A failed first read reports unavailable and disables pin writes. A later failure
retains the last confirmed presentation with a warning. An ambiguous write keeps
the captured original UUID and desired boolean, reconciles without replay, and
offers only an explicit same-desired-state retry if a subsequent authoritative
read does not confirm it. While that read is pending, retry is disabled and guarded against duplicate calls.
Unavailable reconciliation disables writes. A confirming read removes retry
without replay. The retry identifies its original conversation even
when selection has changed. Disconnection disables writes and preserves loaded
history/presentation. Pin management is keyless and never requests a provider.
Unconfirmed operations live only in memory; after quit, core state is read
again. See the acceptance record for execution limits.

## Ask (WIVYN-40)

An `ask_owner` call is an ordinary `tool` item ([ADR-0016](DECISIONS/0016-ask-owner.md), [ask.ts](../packages/protocol/src/modules/ask.ts)). Its `arguments` follow `AskArgumentsSchema`: `question`, optional `detail`, optional `options` (two to four `{ label, description? }`) and optional `allowText` (false only with options). Once answered, the call is `done` and its `details` is `{ answer }`. The app's ask module reads the card from the item and its turn: open while the call runs and the turn is pending, answered once `details.answer` is there, cancelled when the call failed or the turn settled without an answer.

`ask.answer({conversationId, callId, answer})` saves the answer and wakes the call. It is idempotent: the same answer again returns `{ callId, answer }`, a different one is `answer_conflict`. `unknown_ask` means no call is waiting (never asked, stopped, or not yet resumed after a restart), `invalid_answer` an answer outside the options when only options are allowed, `unknown_conversation` an unregistered conversation. After a lost reply the app resends the same answer.

## Plan (WIVYN-70)

`plan.read({conversationId})` and `plan.set({conversationId, on})` answer `{ conversationId, on, ready }` ([plan.ts](../packages/protocol/src/modules/plan.ts)). `on` says the conversation plans first; `ready` is the call ID of the plan Wivyn handed in since planning was turned on, the one the owner can start, else null. `set` refuses while a turn of the conversation is pending (`conversation_busy`) and clears `ready`; `changed` says a conversation's state changed, also when `plan_ready` hands a plan in.

A `plan_ready` call is an ordinary `tool` item. Its `arguments` follow `PlanArgumentsSchema`: `plan`, Markdown, and `steps`, one to 50 short sentences, which the plan module writes to the task list as pending. The call ends its turn. The app's plan card offers 开始执行 while `on` and `ready` is the call's ID and its turn is over: it sets `on` to false, then submits the pinned-`requestId` execution message as the owner.

## Subagents (`task`, WIVYN-109)

A `task` call (`TaskArgumentsSchema` in [task.ts](../packages/protocol/src/modules/task.ts): `{ kind: 'explore' | 'general', description, prompt }`) runs a single-level Pi Durable child conversation owned by the tool call and records `TaskDetailsSchema` (`{ conversationId, kind }`) on the tool item as soon as it starts. Child conversations are excluded from `conversations.list` and `session_search` indexing, and appear inline in the parent turn's trace with their `kind`, `description` and returned report.

## Turn changes and rewind (WIVYN-110)

`changes.list({ conversationId })` ([changes.ts](../packages/protocol/src/modules/changes.ts)) returns `{ conversationId, turns }`, one `TurnChangesSummary` (`{ requestId, files, hasUnknownEffects }`) per turn with controlled file changes or `unknown`-effect commands; `changes.changed` announces updates.

`rewind.preview({ conversationId, requestId })` ([rewind.ts](../packages/protocol/src/modules/rewind.ts)) compares current disk state against each file's expected `postState` across `requestId` and later turns, returning `{ conversationId, requestId, previewToken, undoneTurns, files, hasUnknownEffects, hasRunningProcesses }` (`status`: `clean` | `conflict` | `incomplete`; `reason`: `external_edit` | `missing_baseline` | `untrackable_path`). A shell or background command in a turn sets `hasUnknownEffects` but does not make later file-tool baselines incomplete: rewind restores what the file tools wrote and leaves command effects alone. `rewind.apply({ operationId, conversationId, requestId, previewToken, mode, eraseMind?, conflictDecisions? })` validates `previewToken` and per-path decisions under `conversations.withMutationLock` and `changes.withPathLocks`, restores/deletes files via an idempotent journal (`RewindJournalDoc`), forks a new conversation before `requestId` while keeping the original intact, and selects the fork.

## Notifications (WIVYN-111)

`notifications.posted` ([notifications.ts](../packages/protocol/src/modules/notifications.ts)) is a `Notice`: `{ eventId, conversationId, requestId, kind, durationMs? }` about one of the owner's root conversations, never a subagent's. `kind` is `completed` or `failed` when a turn settles (a stopped turn is never announced, and a turn that ended by handing in a plan is announced only as `plan_ready`), `waiting_ask` while `ask_owner` waits, or `plan_ready`. The core reads every conversation's working state, not the one attached activity stream, so conversations off screen are covered. `eventId` is the same whenever the same thing is announced again, as after a restart replays it; the app notifies once per `eventId`, never about the conversation in front of the owner, and for `completed` only after a turn of 15 seconds or more.

## Background processes (WIVYN-72)

Wivyn starts a background process with `process_start({ command, cwd? })`, reads what it wrote since its last read with `process_output({ id, wait? })` (`wait` seconds, at most 120, for it to exit first) and stops it with `process_kill({ id })` ([processes.ts](../packages/protocol/src/modules/processes.ts)). Each result ends with the process's id, how it stands and its command; its details are the `Process`.

A `Process` is `{ id, command, cwd, status, exitCode, signal, startedAt, endedAt }`. `status` is `running`, `exited` (with its exit code, or the signal that ended it) or `killed` (by Wivyn, the owner or the core closing). Processes belong to the owner's conversation; a subagent's belong to its parent's. A conversation runs at most 8 at once and keeps its 20 latest ended ones; each keeps its latest 256,000 characters of output, plain text with terminal escapes removed.

`list({ conversationId })` gives a conversation's processes, newest first. `output({ conversationId, id, after? })` gives the last 64,000 characters after position `after` (from the start without it), `skipped`, the characters between `after` and the text, and `next`, where to read from next; positions count characters since the process started. `kill({ conversationId, id })` ends the process and everything it started, SIGTERM then SIGKILL after two seconds, and answers it. Errors: `unknown_conversation`, `unknown_process`. `changed` says a conversation's process started or ended; `output` says one wrote more, at most four times a second.

## Models and the composer (WIVYN-39)

The `models` module owns model configuration. `settings({})` returns `{ model, modelSource }`; `save(input)` writes `~/.wivyn/config.json` and applies it live. Model input accepts providers with an optional write-only `apiKey`; status replies never carry a key, and their schema rejects one. Both carry the optional `slots` (`{ title?: { provider, modelId }, mind?: { provider, modelId } }`), the model each slot uses; status returns them as saved, even when a slot's model is gone and the core falls back to the default. The optional `embedding` (`{ provider, modelId, dimensions }`) is carried the same way. `discover` and `test` probe a provider without saving (errors are `ModelProbeCode`s such as `auth`, `url`, `timeout`). See [home settings](CONFIGURATION.md) for file formats and live update semantics.

`composer({conversationId})` returns the conversation's model controls. `choose({conversationId, modelId, provider?, thinking?})` changes that conversation's native `pi.agent.model` (and resets `pi.agent.thinkingLevel` to the chosen model's default or explicit `thinking`); an unknown model is `unknown_model`. `thinking({conversationId, thinking})` changes only that conversation's `pi.agent.thinkingLevel` (`off`, `low`, `medium`, `high` or `max`).

The value contains `conversationId`, configured `models` with `id`, `label`, `provider` and optional `providerName`, `contextWindow` and `reasoning`, nullable `current` and `currentProvider`, optional `thinking`, nullable `context` (with optional `cacheRead` and `cacheWrite`), and `images`. It never includes credentials, provider objects, transcripts, or native IDs. The gateway catalog contains the default and optional additional IDs from the same model configuration. Selection uses Pi Durable configure, persists in SQLite, survives startup and extension refresh, and falls back to the default when the configured catalog removes it. An already prepared generation retains its captured model. Composer disables model changes during an active turn.

Context reads the active fork-aware native `conversation.context()`. `reportedTokens` is the newest applicable provider usage total after the latest head marker, or null. `estimatedTokens` sums Pi AI's message estimator after that report, or across all active messages if no report exists. `tokens` is their sum. This matches the pinned Pi Durable 1.4.0 compaction estimator, rather than lifetime spend or transcript-page size. `limit` is each model's configured `contextWindow` (`32,768` is the fallback for `WIVYN_MODEL_*` environment configuration). `CompactionPreferenceSchema` (`compaction: { enabled, thresholdPercent: 75 | 85 | 90 }`, default `85`) and `compactionPolicyFor` determine `compaction.enabled`, `blockingAt` and nullable `backgroundAt`; `compacting` comes from `pi.live.compactions`. Threshold distance is an estimate, not a countdown guarantee. Pi also requires a compressible prefix and keeps recent content. Newly rendered prompt changes can alter the next preparation's estimate.

Composer receives the required nullable `ConversationMetadata.project` and binds a project as described under [conversation projects](#conversation-projects-wivyn-26-and-wivyn-41). The project chip and header share the persisted directory binding. Model changes preserve cwd, and project changes preserve the selected model.

## Skills, MCP, Web, Memory and Todo

- **Skills** ([skills.ts](../packages/protocol/src/modules/skills.ts)): `list({ conversationId?, cwd? })` returns up to 256 `FileSkill` metadata entries without instructions; `read({ name, conversationId?, cwd? })` returns the full `FileSkill`. Errors: `unknown_skill`, `invalid_metadata`, `skill_too_large`.
- **MCP** ([mcp.ts](../packages/protocol/src/modules/mcp.ts)): `list({})` returns startup server states (`connected` | `failed`); `save({ json })` and `remove({ name })` update `mcp.json` and return `{ servers, pending, stale }` so the app can prompt for an in-place core restart. Errors: `invalid_mcp_config`.
- **Web** ([web.ts](../packages/protocol/src/modules/web.ts)): `settings({})` and `save({ provider, apiKey?, baseUrl? })` return `{ provider, configured, source, baseUrl? }` without returning any key. Errors: `invalid_web_config`, `key_required`.
- **Memory** ([memory.ts](../packages/protocol/src/modules/memory.ts)): the graph methods described below. Original-message session search is her own `session_search` tool and has no protocol method (removed in WIVYN-173, when the mind page had no place for it). File listing/read/write/remove and file-search replies are deleted.
- **Todo** ([todo.ts](../packages/protocol/src/modules/todo.ts)): `read({ conversationId })` returns `{ conversationId, todos }` (`unknown_conversation` if unregistered); `changed({ conversationId })` announces task list updates.

## Desktop contract (`desktop.ts`, legacy)

`@wivyn/protocol` still declares `desktop.chooseDirectory({ defaultPath? })` and `desktop.openLink({ target, cwd })` ([desktop.ts](../packages/protocol/src/modules/desktop.ts)), which share the link-parsing helpers (`linkTarget`, `codePath`, `MAX_LINK_LENGTH` = 2048). `apps/macos` does not serve `desktop.*` over stdio: it opens folders with `NSOpenPanel` and opens external/file links through SwiftUI/AppKit directly.

## Mind contracts (WIVYN-138, WIVYN-170, WIVYN-171)

Memory and emotion methods are served by the core and included in generated Swift. Self and pulse methods are also served. Removed file methods remain absent. `memory.nodes` lists what she holds now first and the newest first, and each edge of `memory.node` carries `other`, the summary of the node at its far end, so the mind page names a link without another call; an edge whose far end is gone is left out (WIVYN-173).

| Contract | Methods | Events |
| --- | --- | --- |
| `memory` | `nodes({query?,kind?,scope?,cursor?})` → `{nodes,next}`; `node({id,edgesCursor?,evidenceCursor?})` → `{node,edges:[{from,to,kind,other}],evidence,nextEdges,nextEvidence}`; `revise({id,title?,content?,whenToRecall?})` → `{changesetId,nodeId}`; `forget({id})` → `{changesetId}` | existing `changed` |
| `emotion` | `thread({days})` → daily `date`, `tone` (`low/even/bright`) and `felt`; `concerns({cursor?})` → `{concerns,next}`; `release({id})` → `{changesetId}` | `changed` |
| `self` | `portrait({cursor?})` → `{narrative,dispositions,relationship:{summary},next}` | `changed` |
| `pulse` | `presence({})` → `{text,composedAt}`; `presenceShown({composedAt})` → `null`; `changesets({cursor?})` → `{changesets,next}`; `changeset({id,opsCursor?,rejectedCursor?})` → kind, summary, origin, operations, rejections, nextOps/nextRejected and reverted state; `revert({id})` → `{changesetId,skipped,nextSkipped}`; `status({cursor?})` → state, last sleep time, visibility events and nextEvents; `settings({budget?})` → `{budget}`; `explorations({cursor?})` → `{explorations,next}` | `changed`, `presence` |

The internal journal now records hash mismatches as durable `tamper` events and continues startup (WIVYN-179); those events are now available through pulse.status. No wire schema changed in that slice. WIVYN-148 adds internal `pulse.forget({nodeId}|{turns})` and `forget_unreachable` events in the local store, now also used by the owner-facing memory.forget method. Forgetting changes the model/mind channel; immutable stored entries are retained. WIVYN-149 adds internal sanitized compaction and local `compaction_degraded` events; there is no new wire method.

Views contain words, enums and bounded lists. Mood, temperament, relationship strength and activation scores never cross this boundary as floats. Evidence includes the original quote, turn identity and offsets, plus whether the source conversation is available. Operation views carry readable before/after text, not raw database records. Exploration settings use integer per-run and daily token counts. The `mind` model slot is implemented for queued post-turn introspection (WIVYN-147); `rewind.apply.eraseMind` is an optional Boolean (default false): after restoring files/forking, pulse either retains and downweights withdrawn evidence or erases it through turn forgetting and selected compensations. The UI switch remains a later slice.

Child mind isolation (WIVYN-152) is enforced internally at task selection and wrapped execution/replay. Root-only sections are omitted; child memory recall is restricted to concepts/procedures. This adds no wire schema or method.

Optional cue embedding (WIVYN-151) uses the existing `embedding` model configuration. New fingerprint, cue planning and background-job interfaces are core-only; no protocol schema changed.


Memory/emotion reads are pure mind views. Node browsing and unfinished concerns use keyed pages of at most 100. Detail edges and evidence each have an independent 100-row cursor; edge order visits outgoing then incoming edges, without duplicate self-links. Cursors bind filters and the viewed node; invalid reuse returns `invalid_cursor`. Search uses lexical FTS and CJK bigrams, with no model calls. Evidence retains original quotes and marks absent source conversations unavailable. Owner revision appends a new non-episode version, retains original evidence/triggers, supersedes the old row and returns the new nodeId; an episode returns `episode_immutable`. Revise, forget and concern release are orchestrated by pulse with origin owner. Memory/emotion receive action contributions and never depend on pulse.

Emotion thread covers requested local calendar dates, oldest first. Tone uses the last sample in each local day: valence <= -0.15 is low, >= 0.15 bright, otherwise even; a day without samples is even. Felt contains the last 100 original appraisal sentences in chronological order. Indexed date ranges and keyed pages avoid unbounded truth-table reads. Changed events follow actual participant application, including compensation. No continuous affect, relationship values or graph scores are exposed. Cursor strings allow 2,000 characters, and concern text 4,000, matching current internal bounds (WIVYN-170).


Self portrait returns effective local-day narrative/relationship summaries and held dispositions only, in 100-row pages. It omits relationship metrics and disposition strength. Pulse presence reads do not mark a line seen; presenceShown is a separate timestamp-checked owner action. The presence event includes composedAt. Pulse timeline, detail operations/rejections and visibility events are paged at 100. Operation before/after strings are projections of explicitly allowed text fields, never serialized raw rows; visibility detail also uses an explicit textual allowlist. Revert returns skipped operations with reasons; nextSkipped can be used as changeset.rejectedCursor on the returned changesetId. Selecting a sleep phase compensates the whole night and stores a final receipt containing all skipped reasons, so timeline and sleep status agree. Budget settings persist through owner-origin journal writes; reads return the default 80,000 per run / 300,000 daily until changed. This does not start exploration. Changed events follow journal commits and actual self applications; no native mind UI is included (WIVYN-171). The mind page reads all of these since WIVYN-174; operation before/after strings are JSON objects of those allowed fields, which the app puts into words. Curiosity operations allow `exploration` (the conversation it was explored in) so a 修枝 row can open it. Every changeset summary carries `kind`, a closed enum the core names at each commit point (the four sleep phases, single-step/night/night-phase/rewind reverts, rewind policy, remembering, revisions, forgetting, releasing a concern, seeing the waking line, the exploration budget, turn introspection and its settled, truncated or malformed outcomes, cue weaving and pruning, Skill drafts and curiosity states); `summary` is the core's English log line and the app never reads it. An unknown kind fails the output boundary. Changesets journaled before kinds existed get theirs derived once by migration into a column outside the hash chain (WIVYN-221). `pulse.explorations` (WIVYN-175) lists her `origin: 'pulse'` conversations newest first, 100 a page, as `{conversationId,title,at,live}`, where `live` is whether one is working now; `conversations.list` keeps excluding them.
