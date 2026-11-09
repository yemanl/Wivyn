# Contracts

> **Partly outdated.** [ADR-0019](DECISIONS/0019-native-core.md) keeps the envelope but moves it to stdio, renames `vine` to `module` and generates Swift types from these schemas.

Every boundary is a zod schema in [`@wivyn/accord`](../packages/accord/README.md). Schemas are authoritative; this page explains them.

## The channel (ADR-0017, WIVYN-77)

Pergola reaches every Vine through one call and one event stream ([wire.ts](../packages/accord/src/wire.ts)):

- `window.wivyn.call(vine, method, input)` resolves to the method's output or rejects with an `Error` whose message is a failure code.
- `window.wivyn.on(listener)` receives `{ vine, event, payload }` and returns an unsubscribe function.

Vine names match `^[a-z][a-z0-9-]{0,39}$`, method and event names `^[a-z][A-Za-z0-9]{0,63}$`, failure codes `^[a-z][a-z0-9_]{0,63}$`. A failure crosses the channel only as its code; messages and stacks stay in the process that raised them.

Main checks only the envelope: the sender is the main frame of the one app window at the app URL, the call has exactly three arguments, the names are well-formed and the input is at most 262,144 bytes. It knows no Vine's schema. It forwards the call over the private utility-process port with a fresh correlation UUID, allows 64 calls in flight and answers `runtime_unavailable` after 30 seconds. A malformed or oversized message from Heartwood fails every waiting call. Heartwood looks up the Vine and method and validates input before the handler runs and output before it leaves (replies at most 16,000,000 bytes, events at most 1,000,000). Only Main may ask Heartwood to close; Heartwood finishes running calls first.

Channel failures: `invalid_call` (bad envelope, in Main), `call_too_large`, `unknown_vine`, `unknown_method`, `invalid_input`, `invalid_output`, `reply_too_large`, `vine_failed` (an unexpected exception), `runtime_unavailable` (Heartwood not running, closing or too slow). Each method adds its own codes below.

A built-in Vine's methods and events are declared once in `packages/accord/src/vines/<name>.ts` with `defineContract`. A Heartwood Vine serves its contract as a method table with `serve(contract, handlers)`, and Main serves the `desktop` Vine with `implement(contract, handlers)`; Trellis checks every call against the named Vine's table (`unknown_vine`, `unknown_method`, `invalid_input`, `invalid_output`). Pergola calls a contract through `vineClient(contract)` (`createClient` over the window's channel), which validates the input before sending and the reply before returning it, and reads its events with `listen(contract, event, listener)`, which drops a payload that does not match the event's schema. Heartwood's test fixture has a client for every contract Accord exports, under its export name. A user Vine may serve methods too, each a `method(input, output, handle)` with its own zod schemas.

`models.readiness({})` answers `ready`, `not_configured`, `misconfigured` or `unavailable` (the Harness has closed); Pergola polls it to tell a missing model from a lost Heartwood. `trellis.vines({})` lists every Vine as `{ name, description, source: 'built-in' | 'user', status: 'loaded' | 'failed', error? }`. A failed user Vine is listed by its file name; a loaded one whose newer version failed keeps running and reports `failed` with the reason. `mcp.list({})` lists the servers as `{ name, description, status: 'connected' | 'failed', error? }`.

| Vine | Served by | Methods | Events |
| --- | --- | --- | --- |
| `conversations` | Heartwood | `list`, `select`, `create`, `update`, `snapshot`, `submit`, `cancel` | `changed` |
| `models` | Heartwood | `readiness`, `settings`, `save`, `discover`, `test`, `composer`, `choose` | |
| `pins` | Heartwood | `read`, `set`, `reorder` | |
| `activity` | Heartwood | `attach`, `poll`, `detach` | |
| `ask` | Heartwood | `answer` | |
| `graft` | Heartwood | `list`, `read` | |
| `mcp` | Heartwood | `list` | |
| `hiraeth` | Heartwood | `files`, `read`, `write`, `remove`, `search` | `changed` |
| `vesper` | Heartwood | `run`, `status` | |
| `todo` | Heartwood | `read` | `changed` |
| `plan` | Heartwood | `read`, `set` | `changed` |
| `rewind` | Heartwood | `preview`, `rewind` | |
| `review` | Heartwood | `status`, `diff`, `stage`, `unstage`, `discard`, `commit`, `push`, `draft` | |
| `processes` | Heartwood | `list`, `output`, `kill` | `changed`, `output` |
| `tendril` | Heartwood | `files` | |
| `trellis` | Heartwood | `vines`, `switch` | `changed` |
| `desktop` | Main | `chooseDirectory`, `openLink` | |

## Conversations

`list({})` returns `{ conversations, selectedConversationId }`: every registered conversation in stable creation order, including archived ones, and the one the owner last selected (null when none, or when the saved one is no longer registered). Metadata is `{ conversationId, title, createdAt, updatedAt, archived, project }`; titles trim to 1–100 characters. No native ID, tool record or provider setting appears. `select({ conversationId })` saves the selection in Heartwood (`unknown_conversation` if unregistered); a window opens on it.

`create({ conversationId })` takes a caller-chosen UUID and is idempotent: Heartwood serializes creation and returns the existing metadata for that UUID, including after reopen, without allocating another native conversation. The renderer keeps a creation UUID through an ambiguous reply and reuses it on retry. `update` renames (`{ action: 'rename', conversationId, title }`), archives or restores (`{ action: 'archive', conversationId, archived }`) or binds a project (below). The `changed` event (`{ conversationId }`) follows a creation, an update, an admitted message and an automatic title, so the window re-reads the list at once instead of waiting for its next poll.

`submit(submission)` admits a message: `{ schemaVersion: 1, requestId, conversationId, message, images? }`, the message trimmed to 1–4000 characters. `images` are what the message shows the model: 1–4 (`IMAGE_LIMITS.count`) of `{ mediaType, data }`, PNG, JPEG, GIF or WebP as base64 of at most 4,500,000 characters each; Pergola fits a pasted image within 2000 pixels a side first. The reply means durable admission only; answers arrive through the snapshot. Admission is idempotent by request ID within a conversation: an identical retry converges on the one admitted turn, including after restart, and the same ID with different text is `request_id_conflict`. Other refusals are `agent_not_configured`, `conversation_archived`, `unknown_conversation` and `images_not_supported` (images for a model that does not see them), all decided before anything is saved.

The ledger keeps only the text. A message's images wait in a file under `~/.wivyn/vines/conversations/waiting` from admission until the model has the message, so a start after a crash in between still sends them, and are deleted then. What the model reads of a message is its text first, then its images, then what the running Vines add at the `conversations.input` point (the files it mentions, from Tendril); the snapshot's owner message keeps the text as typed and counts the images as `images`, and the title and memory read only the typed text. When a reply is lost (`runtime_unavailable`), the renderer reads the snapshot: a saved turn with that request ID settles it, otherwise the draft stays locked and the owner may resend it unchanged, which cannot duplicate it. The renderer keeps unsent drafts only while the window is open.

## Files to mention (WIVYN-73)

`tendril.files({ conversationId, query })` returns `{ root, files }`: the conversation project's files for the owner to mention as `@path`, relative to `root`, at most 50 (`FILE_SEARCH_LIMITS`), best match first. A match has the query's characters in order; those in the file's name, at a word's start and in a row count most, and an empty query returns the shallowest paths. In a Git project the files are Git's, tracked and untracked without the ignored, listed again at most every 10 seconds. A conversation without a project has `root: null` and no files. `unknown_conversation` otherwise.

A mention is `@` and what follows up to a space or the next `@`; an `@` right after a Latin letter, a digit or `_.+-` is an email address. On admission Tendril resolves each mention against the conversation's directory, trying the whole text and then each part before a punctuation mark, so `@notes.md，看看` mentions `notes.md`. A text file of at most 100 KB goes to the model whole as `<file path="…">…</file>`, at most ten files and 250 KB a message; a larger or binary file goes as a note to read it with the tools. A mention that is not a file stays plain text.

## Conversation projects (WIVYN-26 and WIVYN-41)

`ConversationMetadata.project` is `null | { cwd: string, branch: string | null }`. Legacy absent values parse as null. The cwd is an absolute existing directory, canonicalised by Heartwood. Branch is current display metadata from `git symbolic-ref`, or null for non-repositories, detached HEAD, or unavailable Git.

Binding a project takes two calls: `desktop.chooseDirectory({ defaultPath? })` opens the system picker in Main and returns the chosen path or null, and `conversations.update({ action: 'project', conversationId, cwd })` binds it (`cwd: null` removes the binding). Heartwood resolves the path to a canonical existing directory and refuses anything else. The renderer gains no filesystem access: it can name a directory, which grants nothing a conversation's tools could not already reach.

Heartwood commits project metadata and native `pi.agent.cwd` atomically in the existing Harness. Missing projects run in the owner's home directory. Existing conversations remain compatible, reconfiguration preserves cwd, and Heartwood exposes no diagnostic HTTP listener. Pi Durable resolves cwd at each tool use. Project selection and clearing therefore reject with `conversation_busy` while any admitted input is pending. A short Engine queue serializes admission through native submit with project mutation, whose pending check and cwd commit share one transaction. Header and Composer controls disable project changes during active or unresolved turns. Relative answer links resolve against the shown conversation's cwd; tilde paths remain home-relative.

The sidebar groups unpinned live conversations by the full cwd, labels each group with its basename, and puts unbound chats under 日常. Equal basenames remain separate groups with full-path titles. Pins retain ordering and archived conversations remain in 已归档.

## Transcript v2 (WIVYN-36)

The snapshot (`SnapshotSchema`, `schemaVersion: 2`, defined in [transcript.ts](../packages/accord/src/transcript.ts)) is Heartwood's projection of a conversation's Rings: fork-aware Pi Durable history plus the live `pi.live` document. `conversations.snapshot({ conversationId, page? })` returns it.

- `turns`: the whole admission ledger in order, one `{ requestId, message, status }` per request, `status` one of `pending`, `answered`, `failed`, `cancelled`. The composer reads only this to decide a lost send or stop; it asks for `page: { limit: 0 }`.
- `items`: one page of the ordered transcript. Every item has `seq` (its position in the whole projection), `requestId` (null when the entry belongs to no admitted request) and `live`. Types: `message` (`role` `owner` or `wivyn`, `text`), `reasoning` (`text`), `tool` (`callId`, `name`, `arguments`, `status` `pending`/`running`/`done`/`error`, `output` text, `truncated`, `details`, `contentType`), `error` (`code: "provider_failed"`, after a failed turn's items) and `partial` (text committed before the owner stopped the turn).
- `contentType` is decided by Heartwood from the tool's own metadata, never its name: `terminal` when the tool declares `content: 'terminal'` (`bash`), `diff` when `details` carries a `diff` string (`edit`, `write`), `file` when it declares `content: 'file'` (`read`), `search` when it declares `content: 'search'` (`find`, `grep`), otherwise `json` when the output parses as a JSON object or array, else `text`. Every tool call, `ask_owner` included, is a `tool` item; Pergola may show a tool its own way through a Vine's tool view.
- Live items come from the in-flight generation and running tool slots; the next read may replace them. Committed items never change `seq`, except that a tool item's status, output and details fill in when its result commits.
- Paging: without `before`, the newest `limit` items (default 100, at most 200); with `before`, the `limit` items just before that `seq`. `page.before` is the cursor for the next older page, or null at the first item. Each text field and every string inside `arguments`/`details` is capped at 65,536 characters.

Each read projects the whole history; caching the committed projection is a follow-up if long conversations make polling slow.

## Per-turn file changes (WIVYN-43)

Transcript items add strict `changes` records with `seq`, `requestId`, `live`, `files: [{path, diff}]`, `incomplete`, and optional `coverage: {scope: "project" | "tools", skipped}`. Heartwood emits them for settled answered, failed, and cancelled turns. File rows open saved diffs through the existing TraceDiff. Coverage counts skipped file versions, not unique paths. Legacy items without coverage remain readable.

Before the first model request of each turn, Heartwood commits a typed native Pi Durable `wivyn.turn-changes` document. For a selected Git directory it snapshots current tracked and nonignored untracked file contents under that directory. It compares the settled filesystem against that baseline, never HEAD or the index. Existing dirty content is the before version. Shell and unknown Vine mutations inside this scope are included. Renames appear as deletion and addition. Repeated writes collapse to the observed net change. Net-zero changes disappear. Git inspection does not write the index.

Only ordinary visible text paths qualify. Hidden components, ignored files, sensitive filename patterns, symlinks, multiply linked files, binary content, and unreadable files are excluded. Each snapshot allows 2,000 files and 1,048,576 text characters. Each version allows 16,384 characters and 65,536 bytes, with fatal UTF-8 decoding. Git enumeration allows 1,048,576 output bytes and two seconds per command. Skips or enumeration failures mark incomplete coverage. Snapshots retain at most 2,000 ignored path identities without reading their contents. Ignore and unignore transitions omit that path and mark coverage incomplete, including tracked files matched by ignore rules. Disappeared baseline paths require a current Git eligibility check and filesystem absence before deletion. Legacy baselines without exclusion metadata conservatively omit new paths. Unknown versions never become false additions or deletions. Output allows 200 paths of 4,096 characters and 65,536 diff characters. Whole diffs exceeding the budget are omitted. Diffs replace the changed span between a common prefix and suffix.

Without a selected Git project, Heartwood never recursively scans the home or a non-Git directory. Tendril persists bounded before-version intent before a known native write or edit mutates the filesystem. Settlement rereads those exact paths even when cancellation or unsafe recovery loses the tool result. Unknown Vine tools and shell calls mark this scope incomplete, including calls after successful known writes and Vine-only turns. This mode cannot discover arbitrary mutations performed directly by a Vine. Native intent and result capture in a Git project check ignore rules before and after mutation, including tracked paths. Excluded edits omit native diff and patch details. Files outside the selected Git project are outside project coverage and native capture. Non-Git known-path intent retains its existing behavior. Tool arguments and explicit read-tool output are ordinary transcript data and are not filtered by file evidence capture. The UI displays this scope even when all eligible project files were captured.

A Heartwood reconciliation queue saves each finalized delta once, on settlement observation, snapshot, or startup before resume. Reopen reuses finalized diffs without reading today's files. Recovery retains an unfinished baseline or mutation intent until the native input settles. Filesystem mutation and database persistence are separate operations, not an atomic transaction. A process crash after mutation can be reconciled from the saved baseline or intent. Changes made by another process before reconciliation are indistinguishable and are reported as observed project changes, never proven tool attribution. Text capture assumes a stable local project tree. Snapshot data stays in Heartwood-owned private Pi Durable storage and does not enter model context through this document.

## Stopping a turn (WIVYN-17)

`conversations.cancel({conversationId, requestId})` cancels a conversation's outstanding generation and returns `{ requestId, outcome }`. Stopping is conversation-scoped, matching what the runtime can actually abort: the live turn is aborted through Pi Durable and every queued, not-yet-started input of the same conversation is withdrawn. Cancelling never retracts saved messages; each affected request settles durably as `unanswered` with reason `aborted`, which the snapshot reports as `{status: "cancelled", partial}`. Cancel replies carry status only (`pending`/`answered`/`failed`/`cancelled`) — partial text and answers travel through the snapshot, never through the cancel reply.

Cancel is idempotent by request ID: an already-settled request returns its current terminal status without native work, an unknown conversation is `unknown_conversation`, and a request outside the admission ledger is `unknown_request`. A lost cancel leaves the turn running and can simply be repeated. The request stays unsettled only for work the abort cannot reach (task-owned reference requests), and the renderer then keeps verifying by request ID. Calls run concurrently, so an abort that waits for idle never stalls admission.

## Activity

The `activity` Vine follows one conversation's live work. A window attaches to the conversation it shows; attaching again replaces that window's previous stream.

| Method | Input | Output |
| --- | --- | --- |
| `attach` | `{ conversationId }` | `{ streamId }`; no events before this reply |
| `poll` | `{ streamId }` | At most eight validated ActivityEvents; `unknown_stream` once detached |
| `detach` | `{ streamId }` | null after watch cleanup |

The attach handshake pins stream identity before the first poll. Events carry the public conversation UUID, stream UUID, snapshot generation and a monotonic sequence; sequence 1 is an authoritative snapshot and later events are complete bounded projections. Tool names pass through when they are well-formed identifiers (`^[A-Za-z][A-Za-z0-9_-]{0,63}$`) and become `tool` otherwise, so any Vine's tool shows by name. No arguments, tool output, reasoning, prompts, native IDs or diagnostics are serialized. Configured private roots, credentials and obvious path or key patterns are redacted from visible text. Watch overflow, transport failure and gaps require a fresh attachment, never invented replay.

## Pins (Issue #83)

The `pins` Vine has `read({})`, `set({conversationId, pinned})` and
`reorder({expectedRevision, conversationIds})` (T-13 / Issue #136). `set` takes a
public UUID and a boolean desired state; there is no toggle. `reorder` requires a
safe expected revision and a unique full order of the current pinned UUIDs; it
cannot add or remove pins. Each returns `{revision, conversationIds, manualOrder?}`.
The optional literal-true marker records an explicit owner-selected ordering
mode. Absence means the existing registry-order presentation remains authoritative.
The revision is a nonnegative safe integer; the UUID array is unique and bounded
to 32. Failures are `unknown_conversation`, `capacity`, `pins_conflict`,
`pins_unavailable` or `runtime_unavailable`. Pins have no model operation.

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
and history lookup still use the original full list. Archive is
independent and Restore remains necessary before new messages.

Reorder uses the same Engine queue and one native transaction. Expected revision
and complete current membership must match, otherwise `pins_conflict` leaves the
document unchanged. A repeat of the already-confirmed manual order returns current
state without another revision, allowing lost-ACK reconciliation. Set/unset keep
existing semantics; in manual mode a newly pinned UUID appends and unpin removes
only that UUID. Filtered drags replace visible slots in the complete order, leaving
hidden pins in their current slots. No provider, model tool or Renderer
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

## Ask (WIVYN-40)

An `ask_owner` call is an ordinary `tool` item ([ADR-0016](DECISIONS/0016-ask-owner.md), [ask.ts](../packages/accord/src/ask.ts)). Its `arguments` follow `AskArgumentsSchema`: `question`, optional `detail`, optional `options` (two to four `{ label, description? }`) and optional `allowText` (false only with options). Once answered, the call is `done` and its `details` is `{ answer }`. Pergola's ask Vine reads the card from the item and its turn: open while the call runs and the turn is pending, answered once `details.answer` is there, cancelled when the call failed or the turn settled without an answer.

`ask.answer({conversationId, callId, answer})` saves the answer and wakes the call. It is idempotent: the same answer again returns it, a different one is `answer_conflict`. `unknown_ask` means no call is waiting (never asked, stopped, or not yet resumed after a restart), `invalid_answer` an answer outside the options when only options are allowed, `unknown_conversation` an unregistered conversation. After a lost reply the renderer resends the same answer.

## Plan (WIVYN-70)

`plan.read({conversationId})` and `plan.set({conversationId, on})` answer `{ conversationId, on, ready }` ([plan.ts](../packages/accord/src/vines/plan.ts)). `on` says the conversation plans first; `ready` is the call ID of the plan Wivyn handed in since planning was turned on, the one the owner can start, else null. `set` refuses while a turn of the conversation is pending (`conversation_busy`) and clears `ready`; `changed` says a conversation's state changed, also when `plan_ready` hands a plan in.

A `plan_ready` call is an ordinary `tool` item. Its `arguments` follow `PlanArgumentsSchema`: `plan`, Markdown, and `steps`, one to 50 short sentences, which the plan Vine writes to the task list as pending. The call ends its turn. Pergola's plan card offers 执行 while `on` and `ready` is the call's ID and its turn is over: it sets `on` to false, then sends 按计划执行 as the owner.

## Review (WIVYN-71)

The review Vine works on the repository the conversation's project folder is in, at its top level ([review.ts](../packages/accord/src/vines/review.ts)). `status` answers `no_project`, `not_git` with the folder, or the `repository`: `root`, `branch` (null when detached), `upstream`, `ahead`, `behind` and the changed `files`, each `{ path, from, staged, unstaged }` with a change (`added`, `modified`, `deleted`, `renamed`, `copied`, `typechange`, `untracked`, `conflicted`) or null. Paths are relative to the top level, as Git names them.

`stage`, `unstage` and `discard` take paths `status` lists, staged or not as the method needs, and refuse any other with `unknown_path`; they answer the new status. `discard` puts a tracked file back as the index has it and deletes an untracked one. `diff({ path, staged })` gives one file's diff in the trace's line format; an untracked file reads as all new. `draft` asks the default model for a commit message for what is staged, in the style of the recent subjects (`nothing_staged`, `no_model`, `draft_failed`).

`commit({ message })` and `push` answer `{ ok: true, ... }` or `{ ok: false, reason, detail }`, `detail` being Git's own words without its hints. A push without an upstream sets one of the same name on `origin`, or on the only remote. Git never prompts: a push that would ask for credentials fails with `auth`, and one that takes over a minute with `timeout`.

## Background processes (WIVYN-72)

Wivyn starts a background process with `process_start({ command, cwd? })`, reads what it wrote since its last read with `process_output({ id, wait? })` (`wait` seconds, at most 120, for it to exit first) and stops it with `process_kill({ id })` ([processes.ts](../packages/accord/src/vines/processes.ts)). Each result ends with the process's id, how it stands and its command; its details are the `Process`.

A `Process` is `{ id, command, cwd, status, exitCode, signal, startedAt, endedAt }`. `status` is `running`, `exited` (with its exit code, or the signal that ended it) or `killed` (by Wivyn, the owner or Heartwood closing). Processes belong to the owner's conversation; a subagent's belong to its parent's. A conversation runs at most 8 at once and keeps its 20 latest ended ones; each keeps its latest 256,000 characters of output, plain text with terminal escapes removed.

`list({ conversationId })` gives a conversation's processes, newest first. `output({ conversationId, id, after? })` gives the last 64,000 characters after position `after` (from the start without it), `skipped`, the characters between `after` and the text, and `next`, where to read from next; positions count characters since the process started. `kill({ conversationId, id })` ends the process and everything it started, SIGTERM then SIGKILL after two seconds, and answers it. Errors: `unknown_conversation`, `unknown_process`. `changed` says a conversation's process started or ended; `output` says one wrote more, at most four times a second.

## Models and the composer (WIVYN-39)

The `models` Vine owns model configuration. `settings({})` returns `{ model, modelSource }`; `save(input)` writes `~/.wivyn/config.json` and applies it live. Model input accepts providers with an optional write-only `apiKey`; status replies never carry a key, and their schema rejects one. `discover` and `test` probe a provider without saving (errors are `ModelProbeCode`s such as `auth`, `url`, `timeout`). See [home settings](FILE-CONFIGURATION.md) for file formats and live update semantics.

`composer({conversationId})` returns the conversation's model controls. `choose({conversationId, modelId, provider?})` changes only that conversation's native `pi.agent.model`; an unknown model is `unknown_model`.

The value contains `conversationId`, configured `models` with `id`, `label`, and `provider`, nullable `current`, and nullable `context`. It never includes credentials, provider objects, transcripts, or native IDs. The gateway catalog contains the default and optional additional IDs from the same model configuration. Selection uses Pi Durable configure, persists in SQLite, survives startup and extension refresh, and falls back to the default when the configured catalog removes it. An already prepared generation retains its captured model. Composer disables model changes during an active turn.

Context reads the active fork-aware native `conversation.context()`. `reportedTokens` is the newest applicable provider usage total after the latest head marker, or null. `estimatedTokens` sums Pi AI's message estimator after that report, or across all active messages if no report exists. `tokens` is their sum. This matches the pinned Pi Durable 1.2.0 compaction estimator, rather than lifetime spend or transcript-page size. `limit` is the actual configured runtime model window, currently the gateway adapter's conservative 32,768. Runtime defaults determine `compaction.enabled`, `blockingAt`, and nullable `backgroundAt`; `compacting` comes from `pi.live.compactions`. Threshold distance is an estimate, not a countdown guarantee. Pi also requires a compressible prefix and keeps recent content. The current default background threshold is negative for a 32k gateway window, which the UI displays as already reached. Newly rendered prompt changes can alter the next preparation's estimate.

Composer receives the required nullable `ConversationMetadata.project` and binds a project as described under [conversation projects](#conversation-projects-wivyn-26-and-wivyn-41). The project chip and header share the persisted directory binding. Model changes preserve cwd, and project changes preserve the selected model.

## Desktop: opening links (WIVYN-27)

`desktop.openLink({ target, cwd })` is served by Main, not Heartwood. It opens a link from Wivyn's answer outside the window, which itself never navigates. Main reads the target with Accord's `linkTarget` ([open-link.ts](../packages/accord/src/open-link.ts)) and does not trust the renderer's reading: `http`, `https` and `mailto` URLs open in the browser; a `file://` URL, an absolute, `~`-based or relative path (with an optional `:line[:column]` or `#Lline` suffix, which is dropped) opens in a text editor when it names an existing regular file. Relative paths resolve against `cwd`, the shown conversation's project, or the home directory when it is null. Failures are `invalid_link` (any other scheme, an anchor, a protocol-relative URL), `file_unavailable` or `open_failed`. A target is at most 2048 characters.
