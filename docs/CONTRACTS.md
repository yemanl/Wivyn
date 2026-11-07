# GUI and engine transport contract

## Per-turn file changes (WIVYN-43)

Transcript items add strict `changes` records with `seq`, `requestId`, `live`, `files: [{path, diff}]`, `incomplete`, and optional `coverage: {scope: "project" | "tools", skipped}`. Heartwood emits them for settled answered, failed, and cancelled turns. File rows open saved diffs through the existing TraceDiff. Coverage counts skipped file versions, not unique paths. Legacy items without coverage remain readable.

Before the first model request of each turn, Heartwood commits a typed native Pi Durable `wivyn.turn-changes` document. For a selected Git directory it snapshots current tracked and nonignored untracked file contents under that directory. It compares the settled filesystem against that baseline, never HEAD or the index. Existing dirty content is the before version. Shell and unknown Vine mutations inside this scope are included. Renames appear as deletion and addition. Repeated writes collapse to the observed net change. Net-zero changes disappear. Git inspection does not write the index.

Only ordinary visible text paths qualify. Hidden components, ignored files, sensitive filename patterns, symlinks, multiply linked files, binary content, and unreadable files are excluded. Each snapshot allows 2,000 files and 1,048,576 text characters. Each version allows 16,384 characters and 65,536 bytes, with fatal UTF-8 decoding. Git enumeration allows 1,048,576 output bytes and two seconds per command. Skips or enumeration failures mark incomplete coverage. Snapshots retain at most 2,000 ignored path identities without reading their contents. Ignore and unignore transitions omit that path and mark coverage incomplete, including tracked files matched by ignore rules. Disappeared baseline paths require a current Git eligibility check and filesystem absence before deletion. Legacy baselines without exclusion metadata conservatively omit new paths. Unknown versions never become false additions or deletions. Output allows 200 paths of 4,096 characters and 65,536 diff characters. Whole diffs exceeding the budget are omitted. Diffs replace the changed span between a common prefix and suffix.

Without a selected Git project, Heartwood never recursively scans the home or a non-Git directory. Tendril persists bounded before-version intent before a known native write or edit mutates the filesystem. Settlement rereads those exact paths even when cancellation or unsafe recovery loses the tool result. Unknown Vine tools and shell calls mark this scope incomplete, including calls after successful known writes and Vine-only turns. This mode cannot discover arbitrary mutations performed directly by a Vine. Native intent and result capture in a Git project check ignore rules before and after mutation, including tracked paths. Excluded edits omit native diff and patch details. Files outside the selected Git project are outside project coverage and native capture. Non-Git known-path intent retains its existing behavior. Tool arguments and explicit read-tool output are ordinary transcript data and are not filtered by file evidence capture. The UI displays this scope even when all eligible project files were captured.

A Heartwood reconciliation queue saves each finalized delta once, on settlement observation, snapshot, or startup before resume. Reopen reuses finalized diffs without reading today's files. Recovery retains an unfinished baseline or mutation intent until the native input settles. Filesystem mutation and database persistence are separate operations, not an atomic transaction. A process crash after mutation can be reconciled from the saved baseline or intent. Changes made by another process before reconciliation are indistinguishable and are reported as observed project changes, never proven tool attribution. Text capture assumes a stable local project tree. Snapshot data stays in Heartwood-owned private Pi Durable storage and does not enter model context through this document.

## Current transport

Heartwood exposes only the private Electron worker port; there is no HTTP listener. Worker envelopes are versioned by `schemaVersion`: v1 health, submit and close; v2 conversations; v5 activity; v8 pins; v15 turn cancel; v16 ask answers; v17 settings; v18 composer; v19 model probes. WIVYN-75 deleted every other version (memory v3/v4, execution v6, proactive v7, Skill inspection v9, Inbox v10, Routines v11, task custody v12, occurrences v13, Run now v14) together with its feature. Main accepts only version-2 pending journals.

## Conversation projects (WIVYN-26 and WIVYN-41)

`ConversationMetadata.project` is `null | { cwd: string, branch: string | null }`. Legacy absent values parse as null. The cwd is an absolute canonical existing directory chosen by Main. Branch is current display metadata from `git symbolic-ref`, or null for non-repositories, detached HEAD, or unavailable Git.

`chooseConversationProject(conversationId)` accepts exactly one public UUID in preload and Main. Main validates the owning sender, frame, URL, arity, and registry membership before opening the system directory picker. It returns null on cancel or the updated metadata. Its private v2 `update` carries `{ action: 'project', conversationId, cwd }`; renderer `updateConversation` permits only null cwd to remove the binding. No renderer filesystem API is added.

Heartwood commits project metadata and native `pi.agent.cwd` atomically in the existing Harness. Missing projects run in the owner's home directory. Existing conversations remain compatible, reconfiguration preserves cwd, and Heartwood exposes no diagnostic HTTP listener. Pi Durable resolves cwd at each tool use. Project selection and clearing therefore reject with `conversation_busy` while any admitted input is pending. A short Engine queue serializes admission through native submit with project mutation, whose pending check and cwd commit share one transaction. Header and Composer controls disable project changes during active or unresolved turns. Main resolves relative answer links against the selected conversation's cwd; tilde paths remain home-relative.

The sidebar groups unpinned live conversations by the full cwd, labels each group with its basename, and puts unbound chats under 日常. Equal basenames remain separate groups with full-path titles. Pins retain ordering and archived conversations remain in 已归档.

## Private home settings v17

`settings_get`, `settings_model` and `settings_skill` use strict request/reply envelopes with a UUID correlation. Model input accepts provider/baseUrl/modelId and an optional write-only apiKey. Model status contains only provider/baseUrl/modelId/configured. Unknown or secret fields in replies are rejected. A skill read binds the returned name to its request. Requests are bounded to 16,384 UTF-8 bytes, replies to 1,000,000 bytes. Main repeats owning sender, top frame, app URL, arity and schema validation. Preload validates expected kind and correlation before returning a typed value. Heartwood alone persists files and reconfigures Pi Durable. See [home settings](FILE-CONFIGURATION.md) for file formats and live update semantics.

[Schemas](../packages/accord/src/index.ts) are authoritative. Transport schemas are strict: health, submission and admission use `schemaVersion: 1`; conversation management and scoped snapshots use version 2. Unknown fields and unsupported versions are rejected.

## Private Electron transport

Main mediates every renderer call; the renderer has no network access to Heartwood. The same v1 health/admission/submission/snapshot schemas cross an isolated utility-process message port. Requests/replies carry correlation UUIDs, strict allowlisted operations and fixed public errors; `close` is main-only. Main verifies owning webContents, top frame and exact app-local URL; no arbitrary channels or runtime objects cross the bridge.

`getConversation` returns `{ snapshot, pending }` where pending is null or that conversation's original v1 submission persisted by main before transmission. Clear it only when the same conversation/request ID/message appears in the durable snapshot. On relaunch/reconnection, reconcile before retry: if absent, restore the immutable draft and retry its existing UUID/payload. Different payloads cannot replace unresolved admission. ACK remains admission only; assistant text comes from committed snapshot outcomes. Production has no lost-ACK endpoint.

## Issue #21 private contract evolution

Desktop keeps v1 health/submit/close. Private v2 envelopes add:

| Operation | Input | Reply |
| --- | --- | --- |
| `list` | No payload | `{ schemaVersion: 2, conversations: [...] }` in stable creation order, including archived |
| `create` | Public UUID `conversationId` for idempotent creation | Public conversation metadata after the atomic native creation commit |
| `update` | `{ action: "rename", conversationId, title }` or `{ action: "archive", conversationId, archived }` | Updated public metadata |
| `snapshot` | Explicit UUID `conversationId`, optional `page: { before?, limit? }` | [Transcript v2](#transcript-v2-wivyn-36) snapshot scoped to that UUID |

Public metadata is `{ conversationId, title, createdAt, updatedAt, archived }`; titles trim to 1–100 characters, default `Conversation`; UTC timestamps are app metadata/admission times. No native ID/tool records/provider settings appear. Fixed errors continue using the shared v1 error envelope, adding `conversation_archived`; unknown IDs remain `unknown_conversation`, and same-conversation changed payload remains `request_id_conflict`. New admissions to archived conversations fail; previously admitted identical retries remain valid. Request UUIDs may be reused independently in different conversations. ACK means durable admission only.

Preload exposes the `DesktopBridge` from `@wivyn/accord`: the conversation methods above plus `chooseConversationProject`, `cancelTurn`, `answerAsk`, `composer`, `settings`, `pins`, `capabilities` (activity) and `openLink`.

`desktop-pending.json` v2 stores up to 64 distinct conversation submissions, preserving the original UUIDs and normalized text. Main rejects bare v1 single-submission journals without changing their bytes. Only strict version-2 journals are accepted; writes replace them atomically with mode 0600. Each submission inside the journal retains its existing v1 envelope. Matching one snapshot never clears another entry. Invalid/oversized/duplicate journals fail closed and are not overwritten. A different conversation can submit while another remains ambiguous. Same-conversation replacement stays forbidden until reconciliation. Correlation IDs route replies; renderer compares selected UUID before publishing a poll result or submit error. Ordinary unsent drafts remain separate and survive navigation only while the window is open.

Creation commands carry a caller-supplied public UUID. The Engine serializes creation checks and returns existing metadata for that UUID, including after reopen, without allocating another native conversation. The renderer retains a creation UUID through an ambiguous reply and reuses it on retry; successful confirmation clears that in-window retry state. An explicit new action uses a fresh UUID. Native ledger/index creation remains one commit.

## PR #22 review fixes: concurrency and storage failures

Main orders submissions per conversation, including same-ID retries, while journal read-modify-write operations share a short serialized queue. Engine IPC and ACK waiting happen outside that queue. Snapshot reads are independent; reconciliation examines the current journal under the mutation queue and removes only an exact conversation UUID/request UUID/normalized-message match. Selection has its own queue for its temporary file. Shutdown drains submissions and both file queues before closing the Engine. A lost ACK in A therefore does not hold selection, snapshots or submission in B.

The main-to-renderer submit result is validated by `DesktopSubmitResultSchema`: either the existing v1 durable admission or `{ schemaVersion: 1, code: "pending_journal_full", admission: "not_attempted", persisted: false }`. The latter applies only to a new conversation when 64 unresolved entries already exist, checked under the journal queue before any write or Engine submit. Existing retained requests can retry at capacity. The renderer releases its tentative retry identity and keeps an editable unsent draft, explicitly saying it was not sent/saved and will not survive quit. The existing entries remain unchanged.

Filesystem write errors do not return this definite-capacity rejection: rename may have committed despite an error. Main fails journal access closed for the remainder of that process to avoid overwriting uncertain disk contents. The renderer keeps the original request in-window, without promising restart durability. Relaunch rereads the actual journal; retained entries reconcile/retry with their original identity. Successful journal saves followed by uncertain Engine delivery retain the existing durable restart recovery behavior. Atomic rename and mode 0600 are unchanged; no fsync/power-loss guarantee is added.

Unreadable, oversized or corrupt selection preferences set the fixed warning, preserve the original file, and use in-memory selection for that launch. Initial selection falls back to first unarchived, then first registered conversation. History, management and admission remain available when the actual journal is valid. Restart falls back again until the owner repairs the preference. Invalid pending journals continue to fail closed.

## Private activity v5

`capabilities.ts` keeps only the live activity stream. Requests are `{schemaVersion:5,id:UUID,operation,input}`; replies use the matching `id`, the operation as `kind` and a validated `value`, or `kind:error` with `invalid_request | capability_unavailable`. Main validates the owner frame, argument count, strict schema and a 16,384-byte request bound; replies are at most 16,000,000 bytes and each event at most 1,000,000 bytes.

| Operation | `window.wivyn.capabilities` method | Input / value |
| --- | --- | --- |
| `activity_attach` | `attach(conversationId)` | Verified UUID / new stream UUID; no events before this reply |
| `activity_poll` | `poll(streamId)` | Pinned UUID / at most eight validated ActivityEvents |
| `activity_detach` | `detach(streamId)` | UUID / null after watch cleanup |

The attach handshake pins stream identity before the first poll. Events carry the public conversation UUID, stream UUID, snapshot generation and a monotonic sequence; sequence 1 is an authoritative snapshot and later events are complete bounded projections. Tool names pass through when they are well-formed identifiers (`^[A-Za-z][A-Za-z0-9_-]{0,63}$`) and become `tool` otherwise, so any Vine's tool shows by name. No arguments, tool output, reasoning, prompts, native IDs or diagnostics are serialized. Configured private roots, credentials and obvious path or key patterns are redacted from visible text. Watch overflow, transport failure and gaps require a fresh attachment, never invented replay.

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
The existing 64 in-flight/five-second limits apply. Pins have no model operation.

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
