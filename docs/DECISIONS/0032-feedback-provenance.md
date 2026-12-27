# ADR-0032: Establish durable input provenance, feedback attribution, and final-answer delivery

> **Accepted** Generalize durable input provenance across owner, background task, routine, pulse, and internal `onYield` feedback inputs while restricting external and internal delivery to settled final answers.

## Decision

Milestone M2 ([ADR-0031](0031-background-task-ledger.md)) gave background task completion reports
structured durability (`origin: 'backgroundTask'`, `wivyn.task-report`, and wire `source`), but two
attribution gaps remain before any automated continuation can be considered under
[`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) Phase 2:

1. Pi Durable 1.12.0 appends an `onYield` continuation inside `GenerationTask.concludeAnswer()` as a
   plain `pi.user` entry (`UserEntry`) with no `SubmissionRecord`. Core's
   [`projectTranscript`](../../apps/core/src/modules/conversations/transcript.ts) projects every
   `pi.user` entry as `role: 'owner'`, resets `requestId` to `null`, drops the original delegation's
   `requestId` from the subsequent answer, and leaks the continuation text into search and
   introspection ([`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts)
   boundary 2).
2. [`buildRequestResult`](../../apps/core/src/modules/conversations/projections.ts) concatenates
   every `pi.assistant` entry in a request's entry span, so Telegram, automations, and subagent
   callers would merge superseded candidate answers with the final answer. Meanwhile,
   [`automations/runner.ts`](../../apps/core/src/modules/automations/runner.ts) still calls the
   public `conversations.submit`, making routine prompts indistinguishable from owner testimony.

This ADR defines the provenance model, verifiable continuation attribution, candidate/final answer
semantics, compatible wire extensions, and delivery/memory boundaries for M3. Production
auto-continuation remains **disabled**; `onYield` continuations are exercised only through a test
module until Phase 3/4 evidence justifies enabling production triggers. No approval layers or
capability ceilings are added ([ADR-0014](0014-v2-architecture.md)), and existing `steer` /
`followUp` naming stays unchanged.

### 1. Generalized input provenance model

Every user-role model input in Core belongs to one of five durable provenance kinds, extending M2's
`backgroundTask` pattern without replacing it:

| Provenance kind | Producer | Durable storage | Entry kind |
| --- | --- | --- | --- |
| `owner` | Public `conversations.submit` (desktop UI, Telegram owner relay) | `Admissions` row with `origin` omitted (or `'owner'`) + Pi `SubmissionRecord` | `pi.user` |
| `backgroundTask` | Internal `conversations.admitInternalReport` ([ADR-0031](0031-background-task-ledger.md)) | `Admissions` row with `origin: 'backgroundTask'` + `report: InternalReportMeta` + Pi `SubmissionRecord` | `wivyn.task-report` (legacy: `pi.user` + ledger/resolver) |
| `routine` | Internal `conversations.admitRoutineTrigger` (called by `automations/runner.ts`) | `Admissions` row with `origin: 'routine'` + `routine: { automationId, runId, name }` + Pi `SubmissionRecord` | `wivyn.routine-trigger` |
| `pulse` | Internal `conversations.appendExploration` | `Admissions` row with `origin: 'pulse'` + `Registry` `origin: 'pulse'` + Pi `SubmissionRecord` | `pi.user` |
| `internalFeedback` | Pi Durable `GenerationTask.concludeAnswer()` on `onYield` continuation | Display-only `wivyn.feedback` entry (written by `onYield` review task) + Pi `EntryRecord.byTaskId` (no `SubmissionRecord`) | `pi.user` (Pi-appended) |

Other user-role entries in Pi Durable are explicitly kept outside owner testimony:

- **Subagent opening prompts** are recorded in the child conversation's own `Admissions` document via
  `conversations.child` under a durable `parent` entry in `Registry`. Rather than relying only on
  omission from the owner conversation list, internal projections and compaction consult that durable
  child/parent relationship (`isChild` -> internal provenance kind `'delegation'`) so opening child
  prompts are excluded from owner search messages (`messages(childId)`), emit `owner: ''` in
  `evidenceTurns(childId)`, return empty `settledRuns(childId)`, and are labeled `[delegation]`
  (never `[user]`) during child compaction while preserving public wire compatibility.
- **Compaction and reset handoffs** use Pi Durable's `pi.compaction` and `pi.reset` entry kinds, not
  `pi.user`, so they never match `pi.user` projection or search paths.

**Durability across restart, fork, rewind, and pagination:**

- **Restart**: `Admissions` (`wivyn.admissions`), custom input entries (`wivyn.task-report`,
  `wivyn.routine-trigger`), display-only `wivyn.feedback` entries, Pi Durable `SubmissionRecord`s,
  and `EntryRecord.byTaskId` all persist in Pi Durable's SQLite store.
- **Fork and rewind**: [`collectInheritedRequests`](../../apps/core/src/modules/conversations/fork.ts)
  copies `origin`, `report`, `routine`, `snapshot`, and `inherited: { entry, status, answer? }` onto
  each inherited request in the forked `Admissions` ledger. Adding optional `answer?: EntryId` to
  `Inherited` (captured from `SubmissionRecord.answer` when forking) ensures forks retain the exact
  final answer entry ID for settled inherited turns without querying parent submissions. Pi Durable's
  `forkConversation(parent, at)` retains all ancestor entries `<= at` — including `wivyn.task-report`,
  `wivyn.routine-trigger`, `wivyn.feedback`, candidate/final `pi.assistant` entries, and `byTaskId`
  stamps — so provenance and feedback attribution survive both inclusive forks and exclusive rewinds.
- **Pagination**: [`projectTranscript`](../../apps/core/src/modules/conversations/transcript.ts)
  resolves provenance, suppressed continuations, and candidate/final answer stages across the full
  committed entry stream before `transcriptPage` slices by `before` / `limit`, keeping `seq`,
  `requestId`, `provenance`, and `answer` invariant across page boundaries.

### 2. Verifiable identification of `onYield` continuations and multi-steer attribution

Core **never** guesses input provenance from text prefixes, language, empty `requestId`, or a blanket
"no admission => hide" rule.

In Pi Durable 1.12.0 (`harness/submissions.js`, `harness/inbox.js`, `harness/generation.js`):

- Every host-submitted input (idle, `steer`, or `followUp`) creates a `SubmissionRecord` and binds
  its placed `EntryId` via `createSubmission({ status: 'placed', entry })` or
  `placeSubmission(submissionId, entryId)`. Core maps every admitted request (non-inherited via
  `tx.submissionByRequest`, inherited via `inherited.entry`) to `admittedEntries: Map<EntryId, Request>`.
- A queued owner `steer` or `followUp` placed inside `applyBoundary` receives `entry.byTaskId` equal
  to the running `GenerationTask`'s `TaskId`, **but** is always recorded in `admittedEntries` (and in
  Pi Durable's submissions table).
- The **only** `pi.user` entry a `pi.generation` task appends without a `SubmissionRecord` is an
  `onYield` continuation in `concludeAnswer()`. It receives `entry.byTaskId = generationTaskId`, the
  exact same `byTaskId` stamped on the candidate `pi.assistant` entry that triggered `onYield` (both
  for synchronous `kind: 'continue'` and asynchronous `kind: 'tasks'` in the `yield` phase).

Therefore, a shared classifier marks a `pi.user` entry `E` as `internalFeedback` **if and only if**
all of the following verifiable relations hold:

1. `E.id` is **not** in `admittedEntries` and **not** in Pi Durable's independently verified placed
   submissions (`placedSubmissions.inputs` or `placedSubmissions.writes` across the conversation and
   any fork ancestor conversations). Independently placed Pi `input` submissions (distinct from passive
   `write` submissions) also establish request boundaries across `requestResult`, `evidenceTurns`,
   `settledRuns`, and `finalAnswerEntryIds` resolution.
2. `E.byTaskId` is present (`entry.byTaskId !== undefined`).
3. Either:
   - a committed `wivyn.feedback` entry in the conversation matches `generationTaskId === E.byTaskId`
     and `candidateAnswerEntryId < E.id` (primary path for Wivyn review tasks), **or**
   - an earlier answer-phase `pi.assistant` entry with `byTaskId === E.byTaskId` exists in the
     conversation's entry stream (`genAnswer.id < E.id`), searching backward by generation task
     identity and tolerating intervening model-bearing passive writes placed before the continuation
     (structural fallback for bare `onYield` hooks that do not emit `wivyn.feedback`).

**Answer-phase eligibility vs candidate/final stage eligibility:**

- **Answer-phase eligibility** (`isAnswerPhaseAssistant`): matches Pi Durable's `answer()` / `onYield`
  entry condition — a `pi.assistant` entry whose assistant messages ended with `stopReason: 'stop'`,
  `stopReason: 'length'`, or `stopReason: 'toolUse'` with zero `toolCall` blocks. When superseded by
  a subsequent `internalFeedback` continuation (or currently held in `live.run.yield.answer`), the
  entry enters `supersededAnswerEntryIds` and is excluded from delivery replies, evidence,
  introspection, search, and settled `[assistant]` compaction labels.
- **Candidate/final stage eligibility** (`isCandidateEligibleAssistant`): stricter subset requiring
  non-tool-call, non-aborted, non-error, non-truncated `pi.assistant` entries. Governs wire
  `answer: 'candidate'` / `'final'` tagging so length-truncated or empty-tool-use partials remain
  ordinary partials on the wire while still being suppressed when superseded.

**Counterexamples handled cleanly:**

- **Owner types internal prompt text verbatim** (whether idle, `steer`, or `followUp`): the message
  enters via `conversations.submit`, is recorded in `Admissions` and `SubmissionRecord`, so
  `admittedEntries.has(E.id)` is `true`. It remains an `owner` message in transcript, search,
  evidence, and introspection regardless of text content.
- **Legacy or un-admitted `pi.user` entries** (no `Admissions` row and not appended by a generation's
  `onYield` path, e.g., `byTaskId === undefined` or no matching candidate `pi.assistant`): fail
  condition (2) or (3) and stay visible as unattributed owner messages rather than being hidden.

**Multi-steer delegation attribution:**

A single Pi Durable run can accumulate several placed inputs (`live.run.inputs = [sub0, sub1, ...]`)
when owner steers arrive at `postTools` boundaries before `onYield`. All inputs in `live.run.inputs`
settle together on the final `endRun`.

- Attribution **must not** record only the latest message as the delegation. The review task reads
  `live.run.inputs` in placement order inside `runtime.commit(tx => ...)` and resolves every
  `SubmissionId` to its `requestId` via `tx.submission(subId)`:
  - `delegationRequestId`: `runRequestIds[0]` (the opening delegation request that started the run).
  - `runRequestIds`: the full ordered list `[originalRequestId, ...steerRequestIds]` representing the
    effective delegation version in force when the candidate answer was produced.
- Across `handOver(live, gen1, gen2)` after an `onYield` continuation, Pi Durable preserves the exact
  same `live.run.inputs`, so multiple continuations in one run keep the same `delegationRequestId`
  and `runRequestIds`.
- In transcript projection, suppressing an `internalFeedback` `pi.user` entry skips `closeTurn()` and
  preserves `current` (`requestId`) on the active placed request of the run (the original
  `requestId` when unsteered; the latest placed steer's `requestId` when steered, matching
  [`activity/projection.ts`](../../apps/core/src/modules/activity/projection.ts)'s `activeRequestId`).
  Subsequent tool calls, reasoning, and the final answer therefore never lose their `requestId`.

### 3. Durable internal feedback attribution (`wivyn.feedback`) and requested-vs-executed state

Wivyn defines a display-only custom Pi Durable entry token:

```ts
export const FEEDBACK_ENTRY_KIND = 'wivyn.feedback' as const;
```

with **no** `model`, `head`, or `edits` (so it never enters model context or interferes with
compaction/reset boundaries). An `onYield` review task (`kind: 'tasks'` via `hookTask`) appends
`wivyn.feedback` **atomically inside the same `runtime.commit(tx => ...)`** that commits its terminal
`YieldDecision` (or abort/failure outcome), guaranteeing zero crash window between deciding and
recording.

Each `wivyn.feedback` payload records:

- **Producer**: `producer` (module/reviewer identifier), `reviewTaskId` (`runtime.taskId`), and
  `generationTaskId` (`task.owner`, the owning `GenerationTask` ID).
- **Target delegation**: `conversationId` (public UUID), `delegationRequestId` (opening request of
  the run), and `runRequestIds` (all active `requestId`s in `live.run.inputs` in placement order).
- **Candidate basis**: `candidateAnswerEntryId` (from `LiveDoc.run.yield.answer`, already committed
  before the review task starts).
- **Decision**: `decision: 'continue' | 'accept' | 'aborted' | 'failed'`, `decidedAt` (epoch ms), and
  optional bounded `reason` / `summary`.

**Distinguishing requested continuation from executed continuation:**

Because a queued `steer`, `followUp`, `reset`, or conversation `abort` can arrive while review is
running or after the review task completes but before `GenerationTask`'s `yield` phase commits,
Pi Durable's `takesContinuation(continuation, boundary)` may abandon a requested continuation.
Core never treats `decision: 'continue'` alone as executed progress; execution state is derived
durably from the entry log and `LiveDoc`:

- **`executed`** (with `continuationEntryId: E.id`): an `internalFeedback` `pi.user` entry `E` exists
  at `E.id > candidateAnswerEntryId` with `E.byTaskId === generationTaskId` and `!admittedEntries.has(E.id)`.
- **`pending`**: no such `E` exists yet, and `live.run?.taskId === generationTaskId` with
  `live.run.yield?.answer === candidateAnswerEntryId` (crash or wake window between review task
  commit and `GenerationTask` `yield` commit).
- **`abandoned`**: no such `E` exists and `generationTaskId` is no longer waiting in `yield` for
  `candidateAnswerEntryId` (e.g., queued `steer`/`followUp`/`reset` took precedence, or the run was
  aborted / cut off at `restartLimit`).

For `abort` during review (boundary 4 in
[`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts)),
Pi Durable 1.12.0 settles the run `done` with `cut: 'aborted'`. The review task's `abort` handler
commits `wivyn.feedback` with `decision: 'aborted'`, so Core never records an aborted review as
accepted or verified.

**Pi Durable 1.12.0 API boundary and fail-closed rule:**

Pi Durable 1.12.0's public API is sufficient for M3 via async `onYield` tasks (`kind: 'tasks'`):
`EntryRecord.byTaskId`, `LiveDoc.run.{inputs,yield}`, `SubmissionRecord.{entry,answer,status}`, and
`tx.appendEntry` are all public and durable. Synchronous `onYield` (`kind: 'continue'`) runs off the
Session line before `appendAssistant` and cannot atomically record `candidateAnswerEntryId`, so
Wivyn's feedback channel standardizes on async `onYield` tasks. Two gaps remain in Pi Durable 1.12.0:
`YieldDecision` has no `entry?: InputEntry` field to write a custom entry kind directly instead of
`pi.user`, and `RunEnd` does not enumerate superseded candidate/continuation entry IDs. If any future
verification or upstream Pi Durable change breaks the `(byTaskId, !admittedEntries, candidateAnswer)`
link, Core must **fail closed**: keep production auto-continuation off, preserve the failing
attribution test, and request `YieldDecision.entry?: InputEntry` upstream before enabling automatic
continuation.

### 4. Candidate vs final answers and wire compatibility

Define three distinct assistant output states:

- **Progress text**: streaming in-flight partials (`live: true` from `pi.live.generation.message`)
  and intermediate assistant text emitted alongside `toolCall` blocks (`stopReason: 'toolUse'`).
  Never treated as a candidate or final answer.
- **Candidate answer** (`answer: 'candidate'`): a committed non-tool-call, non-aborted, non-truncated
  `pi.assistant` entry that is either (a) currently awaiting `onYield` review
  (`live.run?.yield?.answer === entry.id`), or (b) superseded by a subsequent `internalFeedback`
  continuation in the same run (or earlier than the turn's settled `record.answer` when followed by
  an `onYield` continuation).
- **Final answer** (`answer: 'final'`): the committed `pi.assistant` entry that settled the turn
  (`record.status === 'done' && record.answer === entry.id` without `stopReason: 'length'`, or
  `inherited.status === 'answered' && inherited.answer === entry.id`; for pre-M3 inherited turns
  lacking `inherited.answer`, the last non-tool-call, non-aborted, non-truncated `pi.assistant` entry
  of that turn).

Truncated (`stopReason: 'length'`) and aborted (`stopReason: 'aborted'`) assistant entries remain
`type: 'partial'` items and are neither candidate nor final answers.

**Additive protocol fields and Swift client compatibility:**

In [`Protocol.generated.swift`](../../apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift),
`MessageSource.init(from:)` unconditionally decodes `taskId` and `status`, and
[`Trace.swift`](../../apps/macos/WivynKit/Sources/WivynKit/Trace.swift) routes every message with
`m.source != nil` to `.report(m)` (while `Session+Messaging.swift` filters retry targets by
`source == nil`). Adding new variants to `MessageSourceSchema` (`source`) would crash old Swift
decoders and misclassify routine triggers as background task reports.

Therefore, [`transcript.ts`](../../packages/protocol/src/modules/conversations/transcript.ts) and
[`schemas.ts`](../../packages/protocol/src/modules/conversations/schemas.ts) keep `source`
(`MessageSourceSchema`) **completely unchanged** (background tasks only) and add two separate
optional fields:

1. `provenance?: InputProvenance` on `TranscriptItem` (`type: 'message'`), `Turn`, and `QueuedInput`:
   ```ts
   export const InputProvenanceSchema = z.discriminatedUnion('kind', [
     z.strictObject({
       kind: z.literal('backgroundTask'),
       taskId: z.string().min(1).max(128),
       status: z.enum(['finished', 'failed']),
     }),
     z.strictObject({
       kind: z.literal('routine'),
       automationId: z.string().min(1).max(128),
       runId: z.string().min(1).max(128),
       name: z.string().min(1).max(100),
     }),
     z.strictObject({
       kind: z.literal('pulse'),
     }),
   ]);
   ```
   - `owner` inputs omit `provenance` on the wire (absent = owner), preserving wire compactness and
     compatibility with existing snapshot/queue assertions.
   - `backgroundTask` reports emit **both** `source` (for existing macOS clients) and `provenance`
     (for unified consumers).
   - `routine` triggers emit `provenance` and leave `source` absent so existing macOS clients do not
     crash or render them as background task reports.
   - `pulse` inputs emit `provenance: { kind: 'pulse' }` and leave `source` absent.
   - `internalFeedback` entries are **suppressed from `Snapshot.items`**, never appear in
     `Snapshot.turns` or `Snapshot.queued`, and never emit `role: 'owner'` transcript items. The main
     session transcript shows only real user input (plus explicit admitted non-owner turns tagged with
     `provenance`).
2. `answer?: AnswerStage` (`z.enum(['candidate', 'final'])`) on `TranscriptItem` (`type: 'message'`):
   - Populated on committed (`live: false`) `role: 'wivyn'` candidate and final answer items; omitted
     on `role: 'owner'`, `live: true` partials, and tool-round narration.

**Old-client compatibility:** Swift's `Codable` ignores unknown keys (`provenance`, `answer`) cleanly.
Regenerating `Protocol.generated.swift` via `pnpm swift` adds optional `nil`-defaulted properties
(`provenance: WivynKit.InputProvenance? = nil`, `answer: WivynKit.AnswerStage? = nil`) without
breaking any existing Swift call sites. During `onYield` review, old clients still see candidate text
as progress while `turn.status` stays `'pending'` and `progress.state` stays `'working'`.

### 5. Delivery boundaries: final answer only

Every external and internal delivery consumer must accept only the settled final answer and never
deliver or concatenate a candidate answer:

| Consumer | Current gap | M3 change |
| --- | --- | --- |
| [`conversations/index.ts`](../../apps/core/src/modules/conversations/index.ts) & [`projections.ts`](../../apps/core/src/modules/conversations/projections.ts) (`requestResult` / `buildRequestResult`) | Scans `[target.entry, maxEntryId]` and joins every `pi.assistant` text with `'\n\n'`; merges superseded candidate + final answers and exposes candidate text while pending. | Keep the `[target.entry, maxEntryId]` span (clamped by both `nextBound` so mid-run steers never leak into a steered request and `record.answer` / `inherited.answer`). For settled turns, join all non-aborted, non-error `pi.assistant` texts in the span **except** candidate answers superseded by an internal `onYield` continuation (`candidateAnswerEntryIds`), preserving ordinary-turn narration before tool calls and partial `reply` on `truncation` failures. When `status === 'pending'` (including during `onYield` review), return `reply: ''`. Keep `toolResults` across the full request span (so tool results before and after continuations are preserved). |
| [`channels/telegram.ts`](../../apps/core/src/modules/channels/telegram.ts) | Calls `submission.wait()` then `requestResult()`, concatenating candidate + final answer if `onYield` continued. | `submission.wait()` already blocks until final settlement; fixing `requestResult()` ensures Telegram delivers only the non-candidate settled reply. |
| [`automations/runner.ts`](../../apps/core/src/modules/automations/runner.ts) | Uses public `conversations.submit` and `requestResult()`; concatenates candidate + final into `summary` / `stdout`. | Switch to internal `conversations.admitRoutineTrigger(...)` and rely on candidate-excluding `requestResult().reply` while retaining full-run `toolResults` for `extractStagedBranchFromTools`. |
| [`task/index.ts`](../../apps/core/src/modules/task/index.ts) (synchronous subagent) | Scrapes `messages.filter(m => m.role === 'wivyn').at(-1)?.text` instead of `childResult.reply`. | Use `childResult.reply` directly once `submission.wait()` and `requestResult()` confirm `status === 'answered'`. |
| [`task/background.ts`](../../apps/core/src/modules/task/background.ts) (background subagent) | Scrapes `messages.filter(m => m.role === 'wivyn').at(-1)?.text` with `childResult.reply` fallback. | Prefer `childResult.finalAnswer` (exposed separately on `RequestResult`) with `childResult.reply` fallback before bounding to `MAX_SUMMARY_CHARS` so long pre-tool narration cannot truncate away the final finding; never finalize or report while a child is in `onYield` review. |
| [`notifications/index.ts`](../../apps/core/src/modules/notifications/index.ts) | `settled()` inspects `turns().at(-1)` when `onWorking` drops to `false`; does not guard against an aborted `onYield` review (`cut: 'aborted'`). | Keep `working = true` throughout `onYield` review and continuation (already guaranteed by `TaskGraph` non-background tasks); guard `settled()` to resolve the settled placed turn and suppress `'completed'` when the turn ended via an aborted review (`decision: 'aborted'` / `cut: 'aborted'`). |
| [`activity/projection.ts`](../../apps/core/src/modules/activity/projection.ts) | Already keeps `status: 'pending'` while `record.status === 'placed'` and reads `record.answer` on `'done'`. | Verify via tests that `live.run.yield` stays `status: 'running'` with request `status: 'pending'` until final settlement commits `record.answer`. |
| [`pulse/exploration.ts`](../../apps/core/src/modules/pulse/exploration.ts) | Calls `submission.wait()` then `requestResult()`. | Benefits automatically from final-only `requestResult()`; curiosity is marked `answered` only on final settled answer. |

### 6. Memory, evidence, search, compaction, introspection, and title boundaries

Non-owner inputs (`internalFeedback`, `backgroundTask`, `routine`, `pulse`) and superseded candidate
answers must never become owner testimony:

- **Search** ([`messagesOf`](../../apps/core/src/modules/conversations/transcript.ts) ->
  [`memory/search.ts`](../../apps/core/src/modules/memory/search.ts)): skip all `internalFeedback`
  `pi.user` entries, `wivyn.task-report`, `wivyn.routine-trigger`, any `pi.user` matched to a
  non-owner `Admissions` row (`backgroundTask`, `routine`, `pulse`) or child `delegation`, and any
  `pi.assistant` entry outside `finalAnswerEntryIds` (resolved positively from settled Wivyn
  admissions, independently placed Pi `input` submissions, and the documented pre-M3 legacy
  inherited-without-`answer` fallback). Index only authentic owner messages and final settled Wivyn
  replies.
- **Memory evidence** ([`buildEvidenceTurns`](../../apps/core/src/modules/conversations/projections.ts)):
  emit `owner: ''` whenever `origin` is `'pulse' | 'backgroundTask' | 'routine'` (or legacy
  `backgroundTask`). Because `internalFeedback` is never an admitted request, it never produces an
  `EvidenceTurn`. Exclude superseded candidate `pi.assistant` entries when building `wivyn`.
- **Pulse introspection** ([`buildSettledRuns`](../../apps/core/src/modules/conversations/projections.ts)
  -> [`pulse/introspection.ts`](../../apps/core/src/modules/pulse/introspection.ts)): treat
  `origin === 'routine'` identically to `'pulse'` and `'backgroundTask'` (`owner: ''`), skip
  `internalFeedback`, `wivyn.task-report`, and `wivyn.routine-trigger` inside the `[reqEntry, nextEntry)`
  scan so internal text never enters `run.text` or token counts, and exclude superseded candidate
  `pi.assistant` entries from `wivyn` and `text`.
- **Pulse input cues** ([`pulse/input.ts`](../../apps/core/src/modules/pulse/input.ts)):
  `admitRoutineTrigger` does not update `last_owner_at` or run owner-speech cue injection (matching
  `admitInternalReport`).
- **Compaction** ([`pulse/compaction.ts`](../../apps/core/src/modules/pulse/compaction.ts)):
  `beforeCompact` receives `compaction.entries: readonly EntryRecord[]` alongside `compaction.messages`.
  Align effective messages to entries via exact object reference identity and canonical contribution
  verification (rejecting ambiguous edit/content mappings without guessing from text/timestamp), label
  non-owner inputs distinctly (`[background_task]`, `[routine]`, `[pulse]`, `[delegation]`,
  `[internal_feedback]`) instead of `[user]`, label all `supersededAnswerEntryIds` /
  `candidateAnswerEntryIds` as `[candidate]` rather than `[assistant]`, and fall back conservatively to
  `[input]` / `[assistant_progress]` when alignment or classification is unavailable.
- **Conversation titling** ([`title/index.ts`](../../apps/core/src/modules/title/index.ts)):
  `admitRoutineTrigger` (like `admitInternalReport`, `appendExploration`, and `onYield`
  continuations) never invokes `firstMessageListeners`, so automated prompts never overwrite an
  untitled conversation's title.

### 7. Routine triggers through an internal Core path

Add an internal-only `ConversationsApi.admitRoutineTrigger` method (never exposed on the public
`conversations` wire contract and never settable via `SubmissionSchema`):

```ts
admitRoutineTrigger(input: {
  conversationId: string;
  requestId: string;
  message: string;
  routine: { automationId: string; runId: string; name: string };
  mode?: 'followUp' | 'steer';
}): Promise<Admission>;
```

Behavior mirrors `admitInternalReport` in [`submit.ts`](../../apps/core/src/modules/conversations/submit.ts):

- Awaits `waitForRecovery()`, checks idempotency in `Admissions` (matching `origin: 'routine'` and
  exact `routine` fields; mismatches throw `request_id_conflict`), and persists `origin: 'routine'`
  and `routine` atomically in `Admissions`.
- Submits to Pi Durable with `entry: { kind: 'wivyn.routine-trigger', data: routine }` (model message
  remains `[UserMessage]`).
- Does **not** fire `firstMessageListeners`, does **not** set `ownerMessage: true` on
  `workingListeners`, and does **not** invoke owner-speech `conversations.input` mutations.
- [`recovery.ts`](../../apps/core/src/modules/conversations/recovery.ts) replays unsubmitted
  `origin: 'routine'` rows with `entry: { kind: 'wivyn.routine-trigger', data: request.routine }` so
  crash recovery never degrades them to plain `pi.user`.
- Routine turns remain visible in their conversation so the owner can inspect automation runs, tagged
  with `provenance: { kind: 'routine', ... }` and with `source` omitted for old-client compatibility.
  Unlike background task completion receipts (which `dequeue` refuses), a queued routine trigger in
  a shared conversation may still be dequeued by the owner before placement.

### 8. Test plan matching Phase 2 acceptance

All `onYield` continuation tests use a test-only module (extending
[`controls.ts`](../../apps/core/src/testing/harness/controls.ts) with `wivyn.feedback` recording);
production installs no auto-continuation hook. Required test coverage:

1. **Delegation preservation & transcript cleanliness**: `onYield` continuation keeps the original
   `requestId` on follow-up tools, reasoning, and final answer; the main session transcript contains
   only real owner input (no `role: 'owner'` item for `internalFeedback`); candidate answer carries
   `answer: 'candidate'` and settled final answer carries `answer: 'final'`.
2. **Multi-steer attribution**: Run with `reqA` + `steer` `reqB` + `steer` `reqC` followed by
   `onYield` continuation records `delegationRequestId: reqA` and `runRequestIds: [reqA, reqB, reqC]`
   in `wivyn.feedback` (not merely the latest message), with `status: 'executed'` and exact
   `continuationEntryId`.
3. **Verbatim owner counterexample**: Owner submits text byte-for-byte identical to an internal
   continuation prompt (idle, as `steer`, and as `followUp`); it stays `owner` across transcript,
   `messagesOf`/search, evidence, introspection, and restart.
4. **Delivery final-answer-only**: Under `onYield` continuation, `requestResult`, Telegram delivery,
   automation `summary`/`stdout`, synchronous `task`, background `task`, `notifications`, and
   `activity` stream deliver only the final answer and never deliver or concatenate the candidate
   answer (including while review is pending).
5. **Non-owner testimony isolation**: Verify `internalFeedback`, `backgroundTask`, and `routine`
   inputs never appear as `role: 'owner'` in `memory/search` (`session_search`), never populate
   `owner` in `buildEvidenceTurns` or `buildSettledRuns`/introspection, never label `[user]` in
   compaction, and never trigger `title` auto-naming.
6. **Crash recovery (kill-and-reopen)** at three checkpoints:
   - After candidate answer is committed (`live.run.yield` active, review task waiting).
   - During review wait (reopen, then deliver `continue` signal and confirm continuation executes
     with preserved attribution).
   - After `ReviewTask` commits `wivyn.feedback` + `continue` decision (reopen and verify successor
     generation completes and marks execution cleanly).
7. **Requested vs executed (abandoned continuations)**: Queued `steer`, `followUp`, and `reset`
   arriving during `onYield` review cause Pi Durable to abandon continuation; `wivyn.feedback` is
   derived as `abandoned`, no continuation `pi.user` exists, candidate stands as final for the prior
   run, and the new owner instruction executes without interference.
8. **Cancel/abort during review**: `conversations.cancel` during `onYield` review records
   `decision: 'aborted'`, never triggers continuation, never announces verified completion in
   `notifications`, and does not resurrect after reopen.
9. **Pagination, fork, and rewind**:
   - Paginating (`before` / `limit` = 1, 2, 3) across candidate, suppressed continuation, and final
     answer yields stable `seq`, `requestId`, `provenance`, and `answer`.
   - Inclusive fork, exclusive fork, and rewind across turns containing `onYield` continuations,
     `backgroundTask` reports, and `routine` triggers preserve `inherited.answer`, `origin`,
     `report`, `routine`, `wivyn.feedback`, and suppression/final-answer classification.
10. **Routine and background report provenance & wire compatibility**:
    - Background task reports emit both `source` and `provenance` (`kind: 'backgroundTask'`).
    - Routine triggers emit `provenance` (`kind: 'routine', automationId, runId, name`) and omit
      `source`.
    - [`swift.test.ts`](../../packages/protocol/src/swift.test.ts) passes after `pnpm swift`, and
      existing `MessageSource` schema stays unchanged.

### 9. Out of scope and deferred items

- **Production auto-continuation**: Explicitly out of scope for M3; production keeps default
  behavior until Phase 3/4 evidence is collected.
- **Permission, approval, or capability-ceiling layers**: Forbidden by
  [ADR-0014](0014-v2-architecture.md) and not introduced.
- **Native macOS UI rendering changes**: Frontend will be rewritten; no new Swift UI cards/badges for
  `routine` triggers or `candidate` answers are added in M3 (only `Protocol.generated.swift` stays
  in sync via `pnpm swift`).
- **Backfilling historical pre-M3 entries**: Legacy un-admitted `pi.user` entries and pre-M3
  automation turns are not rewritten in place.
- **Phase 3/4 decision loops, cross-turn goals, and upstream Pi Durable `YieldDecision.entry`**:
  Deferred to later milestones; only the provenance channel and minimal upstream specification are
  established here.

## Consequences

- **Reliable provenance without heuristics**: Every non-owner input carries verifiable ledger,
  custom-entry, or `byTaskId` linkage, eliminating text-prefix parsing and protecting verbatim owner
  messages.
- **Dual field during transition**: Background task reports temporarily emit both `source` and
  `provenance` so existing macOS builds decode without breakage until the new frontend consumes
  `provenance` directly and retires `source`.
- **Single-source final delivery**: Centralizing candidate-answer exclusion and pending suppression in `requestResult` fixes candidate concatenation across Telegram, automations, subagents, and exploration in one boundary while preserving ordinary-turn narration before tool calls and full-run `toolResults`.
- **Minimal rollback surface**: If M3's test review hook is removed, all provenance, suppression,
  final-answer delivery, and attribution tests remain valid and non-destructive to stored history.
