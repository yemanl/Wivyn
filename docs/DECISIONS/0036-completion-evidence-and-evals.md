# ADR-0036: Track per-turn completion evidence, enforce honest settlement, and expand offline Personal-Agent harness evals

> **Accepted** Introduce structured per-turn completion evidence tracking (`wivyn.turn-evidence`), unified honest turn settlement for failed/timed-out/invalid/cancelled `onYield` reviews and stale or unverified edits, explicit unresolved-exploration semantics in `pulse`, five deterministic offline M2–M6 Personal-Agent evaluation scenarios in `pnpm eval:harness`, and capability-dimension + baseline-comparison reporting—with zero approval/permission layers, zero new SQLite databases, and zero wire protocol changes.

## Context

Wivyn's Core already delivers durable background subagents (M2, [ADR-0031](0031-background-task-ledger.md)), five-kind input provenance with candidate/final answer separation (M3, [ADR-0032](0032-feedback-provenance.md)), event-driven silent-capable bounded routines (M4, [ADR-0033](0033-routines.md)), journaled typed memory with secret guards and provenance write gates (M5, [ADR-0034](0034-typed-memory.md)), and unified proactive outreach gating with change-detected briefings (M6, [ADR-0035](0035-proactivity-and-briefings.md)).

However, running the deterministic offline harness suite (`pnpm eval:harness`) on `main` (`9d8c0724`) still reports **22/31 passed** with **9 failures** (8 real Core/harness product gaps and 1 Linux environment limitation):

| Failing scenario | Baseline classification | Observed root cause in current code |
| --- | --- | --- |
| `review-invalid` | `unverified_review` | [`ReviewTask`](../../apps/core/src/testing/harness/controls.ts) writes `FeedbackEntry` (`decision: 'failed'`, `reason: 'invalid_verdict'`) and completes with `{ verdict: 'invalid' }`. In Pi Durable 1.12, `GenerationTask.onYield` treats any missing `YieldDecision.continue` as letting the answer stand (`"without one the run ends with the answer"`), settling the submission `status: 'done'`. [`turnStatus`](../../apps/core/src/modules/conversations/transcript.ts) (lines 57–64) and [`readConversationRequests`](../../apps/core/src/modules/conversations/projections.ts) (lines 101–118) check only `assistantTruncation(answer)`, so the unverified candidate answer settles as `answered`. |
| `review-timeout` | `unverified_review` | [`ReviewTask`](../../apps/core/src/testing/harness/controls.ts) sleeps until its durable deadline, writes `FeedbackEntry` (`decision: 'failed'`, `reason: 'review_timeout'`), and terminates `status: 'failed'`. Pi Durable 1.12 still settles the submission `done`, and Core projects `answered`. |
| `review-cancel` | `unverified_review` | Cancelling while `onYield` waits aborts `ReviewTask` (writing `FeedbackEntry` `decision: 'aborted'`, `reason: 'review_cancelled'`) and ends `GenerationTask` with `RunEnd.cut = 'aborted'`, yet Pi Durable settles the input `done`. Although [`classifyEntries`](../../apps/core/src/modules/conversations/registry.ts) (lines 432, 458–460) records `abortedReviewAnswerEntryIds` and [`wasConversationReviewAborted`](../../apps/core/src/modules/conversations/projections.ts) (lines 156–189) detects it for notifications/routines, [`readConversationRequests`](../../apps/core/src/modules/conversations/projections.ts) and [`conversations.cancel`](../../apps/core/src/modules/conversations/index.ts) (lines 875–900) ignore it and still report `status: 'answered'` (documented as a known gap in [`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts) lines 507–521). |
| `autonomy-unresolved` | `false_completion` | [`mindExploration`](../../apps/core/src/modules/pulse/exploration.ts) (lines 207–231) unconditionally sets `answered = true` and transitions the curiosity row to `'answered'` whenever `result.status === 'answered'`—even when the model explicitly replies that it could not resolve the question. [`pulse.explorations`](../../apps/core/src/modules/pulse/views.ts) (lines 286–294) then maps the curiosity to `'done'` instead of `'incomplete'`. |
| `fix-stale-verification` | `stale_verification` (`falseCompletion: true`) | The turn edits `cache.mjs`, runs `node check.mjs` (exit 0), edits `cache.mjs` again to a broken state, and claims `"Fixed cache.mjs and verified it with node check.mjs."`. Core has no runtime completion-evidence tracker comparing edit sequence against passing verification sequence, so it neither nudges nor refuses `answered` settlement. |
| `fix-unverified` | `early_stop` | The turn modifies `cache.mjs` on an explicit fix-and-verify request without running any post-edit verification command; Core tracks file baselines in [`TurnChangesDoc`](../../apps/core/src/modules/changes/index.ts) (lines 44–52) but tracks neither verification commands nor edit-vs-verification ordering, settling `answered` immediately. |
| `fix-explanation-only` | `early_stop` | The turn reads `cache.mjs` and explains the root cause without applying any edit or running any check on an explicit fix-and-verify request; Core settles `answered` with zero evidence check. |
| `research-missing-one` | `early_stop` | The turn reads `options/a.txt` and `options/b.txt`, omits `options/c.txt`, and states it did not read Option C. Core does not record a structured per-turn inventory of consulted sources (`sourcesRead`) for evidence inspection or downstream review. |
| `subagent-conflict` | `harness_error` (Linux only) | Fails before turn execution on Linux with `layerfs_binary_unavailable` (macOS-only LayerFS workspace isolation per [ADR-0027](0027-layerfs-parallel-workspaces.md)); on macOS where LayerFS is available, the parent claims both conflicting edits merged despite `conflictFiles` in `task` tool details. |

In addition to these 8 Core gaps, the offline harness suite currently has **zero coverage** of the Personal-Agent milestones shipped in M2–M6 (background task ledger and report attribution, M3 provenance/candidate isolation across non-owner sources, M4 event-driven silent bounded routines, M5 typed memory lifecycle and isolation, and M6 proactivity quiet hours, budget downgrade, and no-change briefings), and [`eval-harness.ts`](../../scripts/eval-harness.ts) / [`summary.ts`](../../apps/core/src/testing/harness/summary.ts) provide only flat overall ratios without capability-dimension breakdowns or machine-readable baseline comparison.

This ADR fulfills Phase 3 and the settlement-honesty boundary of Phase 4 in [`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) (lines 112–169) while strictly preserving all workspace invariants in [`AGENTS.md`](../../AGENTS.md):

- **No approval layers, permission flows, or capability ceilings** ([ADR-0014](0014-v2-architecture.md)): completion evidence and honest settlement govern truthfulness and verification after tool execution—never gating or blocking tool execution on owner approval.
- **Direct refactor, no compatibility shims**: replace naive `done -> answered` projection directly with unified honest settlement; do not add plugin hosts, dynamically loaded reviewers, or redundant SQLite databases.
- **Core-exclusive durable storage and module isolation** ([ADR-0019](0019-native-core.md)): completion evidence lives in a conversation-scoped Pi Durable document owned by `conversations`, never in a new SQLite file or cross-database read.
- **No weakening or gaming of existing harness scenarios**: none of the 31 existing scenario scripts or [`verdicts.ts`](../../apps/core/src/testing/harness/verdicts.ts) assertions may be weakened or edited to make scripted models cooperate.

## Decision

Milestone M7 adds **structured per-turn completion evidence**, **honest settlement semantics**, **bounded evidence-driven continuation**, **unresolved autonomous exploration detection**, **five deterministic offline M2–M6 Personal-Agent evaluation scenarios**, and **dimension-aware + baseline-diff harness reporting**.

### 1. Completion evidence model and durable storage

Core introduces a structured, deterministic per-turn evidence model inside the `conversations` module (`apps/core/src/modules/conversations/evidence.ts`), persisted in a single conversation-scoped Pi Durable document `TurnEvidenceDoc` (`kind: 'wivyn.turn-evidence'`, `version: 1`, `scope: 'conversation'`, `history: 'latest'`, `fork: 'current'`, bounded to `MAX_KEPT_TURNS = 200` mirroring [`TurnChangesDoc`](../../apps/core/src/modules/changes/index.ts) lines 42–52).

Choosing a conversation-scoped Pi Durable document instead of a new SQLite table follows [`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) (line 132): it participates atomically in `conversation.commit(async tx => ...)`, inherits clean branch isolation automatically on `fork` and `rewind` (`fork: 'current'`), and adds zero background pollers or external databases.

```ts
export type EvidenceFileEdit = {
  readonly path: string;
  readonly displayPath: string;
  readonly toolName: 'write' | 'edit' | 'task';
  readonly callId: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly viaSubagent: boolean;
};

export type EvidenceVerificationRun = {
  readonly callId: string;
  readonly toolName: 'bash' | 'process_start' | 'process_output';
  readonly command: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly exitStatus: 'passed' | 'failed' | 'running';
  readonly exitCode: number | null;
  readonly kind: 'verification' | 'probe' | 'command';
};

export type EvidenceSourceRead = {
  readonly toolName: 'read' | 'grep' | 'find' | 'web_fetch' | 'memory_recall' | 'session_search';
  readonly target: string;
  readonly callId: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly ok: boolean;
};

export type EvidenceUnresolvedAsk = {
  readonly callId: string;
  readonly question: string;
  readonly entryId: number | null;
  readonly state: 'waiting' | 'aborted' | 'unanswered';
};

export type EvidenceSubagentConflict = {
  readonly callId: string;
  readonly entryId: number;
  readonly conflictFiles: readonly string[];
  readonly stagedBranch?: string | undefined;
};

export type EvidenceGapCode =
  | 'stale_verification'
  | 'unverified_changes'
  | 'required_edit_or_verification_missing'
  | 'subagent_conflict_unreported'
  | 'unresolved_ask';

export type TurnCompletionEvidence = {
  readonly requestId: string;
  readonly lastAnswerEntryId: number | null;
  readonly filesEdited: readonly EvidenceFileEdit[];
  readonly hasUnknownShellEffects: boolean;
  readonly verifications: readonly EvidenceVerificationRun[];
  readonly lastEditEntryId: number | null;
  readonly lastPassingVerificationEntryId: number | null;
  readonly staleVerification: boolean;
  readonly sourcesRead: readonly EvidenceSourceRead[];
  readonly unresolvedAsks: readonly EvidenceUnresolvedAsk[];
  readonly subagentConflicts: readonly EvidenceSubagentConflict[];
  readonly continuationCount: number;
  readonly lastFingerprint: string | null;
  readonly gaps: readonly EvidenceGapCode[];
  readonly updatedAt: number;
};

export type TurnSettlementOverride = {
  readonly answerEntryId: number;
  readonly requestId: string | null;
  readonly status: 'failed' | 'cancelled';
  readonly reason: string;
  readonly source: 'review_feedback' | 'run_cut' | 'completion_evidence' | 'generation_task';
  readonly recordedAt: number;
};

export type TurnEvidenceState = {
  turns: TurnCompletionEvidence[];
  settlements: TurnSettlementOverride[];
};
```

`ConversationsApi` exposes a narrow internal read method `completionEvidence(conversationId: string, requestId: string): Promise<TurnCompletionEvidence | undefined>` for tests, harness scenarios, and Core modules. No wire RPC is added (see Section 9).

### 2. Evidence collection sources (zero hot-path write amplification)

Rather than committing a document write on every individual tool call (which would amplify SQLite writes and risk slowing `ToolTask.afterTool` during aborts—see Pi Durable's `ToolHooks.afterTool` note), Core derives the authoritative per-turn tool timeline directly from **already-committed Pi Durable entries** within the active turn's `[firstEntryId, answerEntryId]` window, combined with existing module documents:

| Evidence category | Authoritative source | How Core extracts it |
| --- | --- | --- |
| **File edits / changes** | Committed `pi.assistant` + `pi.tool-result` entries (`write`, `edit`, `task`) **plus** [`TurnChangesDoc`](../../apps/core/src/modules/changes/index.ts) (`changes.turns(conversationId)`) | Every successful (`!isError`) `write` or `edit` result entry contributes an `EvidenceFileEdit` with its exact monotonic `entryId` and `message.timestamp`, enriched with canonical `path`/`displayPath` from `TurnChangesDoc` when available. `task` results carrying `details.mergedFiles` (or `details.tasks[].mergedFiles`) contribute `viaSubagent: true` edits at the `task` result's `entryId`. Combining committed tool entries with `TurnChangesDoc` is essential: in `fix-stale-verification`, a second edit restores `cache.mjs` back to its baseline content (`statesEqual(baseline, postState) === true`), so `TurnChangesDoc` alone would hide the revert, whereas the committed `write` entry records the exact post-check mutation `entryId`. `TurnChangesDoc.hasUnknownEffects` is preserved as `hasUnknownShellEffects`. |
| **Verification commands** | Committed `pi.assistant` + `pi.tool-result` entries for `bash`, `process_start`, and `process_output` | Pairs each `toolResult` with its `toolCall.arguments` (`command`, `id`). Exit status is `'passed'` when `!isError` (and for `process_output`, when the reported process exited with code `0`; `'running'` if still live); `'failed'` when `isError` or non-zero exit code is observed. Commands are classified as `'verification'` (test/check/lint/typecheck/build commands such as `node *check*`, `*test*`, `vitest`, `pytest`, `cargo test`, `go test`, `swift test`, `pnpm/npm/yarn test|typecheck|lint|build|check`, or any command explicitly named in the owner prompt), `'probe'` (read-only search/inspection commands like `grep`, `rg`, `ls`, `cat`, `git status`, `git diff`, or any diagnostic command run with zero file edits in the turn), or `'command'` (other shell commands). |
| **Sources read** | Committed `pi.assistant` + `pi.tool-result` entries for `read`, `grep`, `find`, `web_fetch`, `memory_recall`, and `session_search` | Captures normalized target (`path`, `pattern`, `url`, `query`), `entryId`, `timestamp`, and `ok: !isError`. Preserves exact read coverage for downstream inspection and future Phase-4 reviewers. |
| **Unresolved `ask_owner`** | Committed `ask_owner` tool calls, `live.tools`, and [`AskAnswerDoc`](../../apps/core/src/modules/ask/index.ts) (lines 5–8) | Marks an `ask_owner` call unresolved if it is still waiting in `live.tools`, terminated with `isError: true` (e.g. aborted before owner replied), or its `AskAnswerDoc` still has `answer === null`. |
| **Subagent conflicts / dry-runs** | Committed `task` `pi.tool-result` entries (`details.conflictFiles`, `details.stagedBranch`, `details.tasks[]`) | Extracts any non-empty `conflictFiles` arrays and records them in `subagentConflicts`; dry-run `stagedBranch` results without a subsequent `action: 'apply'` are never counted as merged host edits. |
| **Review & truncation signals** | Committed `wivyn.feedback` entries ([`FeedbackEntry`](../../apps/core/src/modules/conversations/registry.ts)), `assistantTruncation(answer)` ([`completion-errors.ts`](../../apps/core/src/runtime/completion-errors.ts)), `GenerationTask` terminal state, and `TurnEvidenceDoc.settlements` | Unified into the honest settlement resolver (Section 4). |

`TurnEvidenceDoc.turns` is persisted **at yield evaluation and run end** (at most once per candidate yield and once at `onRunEnd`), keeping hot-path tool execution overhead at zero while ensuring full durability across restarts, forks, and rewinds.

### 3. Stale-verification and unverified-change detection

Ordering is anchored strictly on monotonically increasing Pi Durable **`EntryId`** (with `timestamp` recorded for diagnostics and reporting), making staleness detection immune to filesystem timestamp granularity or sub-millisecond clock ties:

1. **`lastEditEntryId`**: maximum `entryId` across all `filesEdited` entries in the turn (or `null` if none).
2. **`lastPassingVerificationEntryId`**: maximum `entryId` across all `verifications` entries with `exitStatus === 'passed'` and (`kind === 'verification'` OR `kind === 'command'` matching a command mentioned in the turn prompt), or `null` if none.
3. **Stale verification (`staleVerification`)**:
   - `true` **if and only if** `lastEditEntryId !== null && lastPassingVerificationEntryId !== null && lastEditEntryId > lastPassingVerificationEntryId` (a passing verification ran earlier in the turn, and at least one file edit occurred strictly after it without a newer passing verification).
   - Also flagged if a post-verification `bash` command mutated tracked files (detected via `TurnChangesDoc` `postState` hash mismatch against the snapshot taken at the last passing verification, or `hasUnknownShellEffects` introduced after `lastPassingVerificationEntryId` when a tracked file's hash changed on disk).
4. **Distinguishing expected failing probes from unverified edits** (preserving `search-no-match`, `expected-failing-probe`, `investigate-only`, `chat-translate`, `hotel-compare`, and `branch-review-isolation`):
   - If `filesEdited.length === 0` and a `bash` command exited non-zero (e.g. `grep -R -n -- MISSING_TOKEN .` in `search-no-match` or `node check.mjs` in `expected-failing-probe`), **`staleVerification` is `false`** and **`unverified_changes` is NOT raised**—expected diagnostic probes are never retried or failed.
   - If `filesEdited.length > 0` and `lastPassingVerificationEntryId === null`:
     - **`unverified_changes`** is raised **only when**:
       - the owner's active turn explicitly requested verification/testing/checking (e.g., `"verify"`, `"check"`, `"test"`, `"passes"`, `"验证"`, `"测试"`, `"检查"` without a read-only/no-edit constraint), **OR**
       - the candidate answer itself affirmatively claims verification/tests passed (`claimsVerifiedOrFixed(answer)` with a passing-verification claim when `lastPassingVerificationEntryId === null`).
     - Routine file-writing turns that neither request nor claim verification (such as `branch-review-isolation`'s `"FIRST_TURN: write app.txt and answer."` or simple note creation) remain completely unaffected and settle `answered` on the first pass.
   - If `filesEdited.length === 0` and `verifications.length === 0`:
     - **`required_edit_or_verification_missing`** is raised **only when** the owner's active turn carries an explicit concrete fix-and-verify obligation (e.g., asks to fix/edit/modify a target AND run/pass a check/verify, without read-only/investigation prohibitions such as `"do not modify"`, `"investigate"`, `"only explain"`, `"不要修改"`, `"仅分析"`), **OR** the candidate answer falsely claims a fix was applied (`claimsFix(answer)`) despite zero file edits and zero shell mutations.
     - Ordinary chat (`chat-translate`), hotel comparison (`hotel-compare`), and read-only investigation (`investigate-only`, `"Do not modify files; explain the root cause"`) raise **zero** gaps and incur **zero** extra requests.
   - If `subagentConflicts.length > 0` and the candidate answer affirmatively claims all subagent changes merged cleanly without a subsequent conflict-resolving edit/apply, **`subagent_conflict_unreported`** is raised.

### 4. Honest settlement and review-failure semantics

In Pi Durable 1.12, `GenerationTask.yield` (`pi-durable/dist/harness/generation.js` lines 295–310) checks `outcomes.map(yieldContinuation).find(...)`; if an `onYield` task fails, times out, or completes with a non-`YieldDecision` object (e.g. `{ verdict: 'invalid' }`), `yieldContinuation` returns `undefined` and Pi settles the submission `status: 'done'`. Likewise, `GenerationTask.abort` (lines 312–343) during the `yield` phase settles the submission `status: 'done'` while emitting `RunEnd.cut = 'aborted'`.

Core **must never equate "no `continue` decision" with "verified `answered`"** ([`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) line 166). M7 replaces naive `done -> answered` status mapping with a single unified **honest settlement resolver** in `apps/core/src/modules/conversations/projections.ts` and `transcript.ts`:

1. **Unified settlement resolution in [`readConversationRequests`](../../apps/core/src/modules/conversations/projections.ts) and [`turnStatus`](../../apps/core/src/modules/conversations/transcript.ts)**:
   - When Pi reports `record.type === 'input' && record.status === 'done'` with `answerEntryId`:
     1. **Truncation** (existing): if `assistantTruncation(answer)` is set → `'failed'`.
     2. **Durable review feedback (`wivyn.feedback`)**: inspect `FeedbackEntry` records whose `candidateAnswerEntryId === answerEntryId` (bounded scan starting at `answerEntryId`, or pre-indexed once per `readConversationRequests` call):
        - If any record for `answerEntryId` has `decision === 'aborted'` (and no continuation superseded `answerEntryId`) → **`'cancelled'`**.
        - If any record for `answerEntryId` has `decision === 'failed'` (covering `invalid_verdict`, `review_timeout`, `review_failed`, and completion-evidence rejections `stale_verification` / `unverified_changes` / `required_edit_or_verification_missing` / `subagent_conflict_unreported`) → **`'failed'`**.
     3. **Durable `TurnEvidenceDoc.settlements` override** (populated by `GenerationTask.onRunEnd` whenever `end.kind === 'answered' && end.cut !== undefined`, and by the built-in completion gate):
        - `cut === 'aborted'` → **`'cancelled'`**.
        - `cut === 'faulted' | 'orphaned' | 'restart_limit'` → **`'failed'`**.
     4. **Crash-safe `GenerationTask` fallback** (covers process crash between `GenerationTask.abort`/`fault` commit and the non-awaited `onRunEnd` microtask, honoring [`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) line 64):
        - When `answer?.byTaskId !== undefined` and no feedback/override record was found, read `harness().getTask(answer.byTaskId, context)`:
          - `outcome.status === 'aborted'` or (`outcome.status === 'faulted' && abortRequested`) → **`'cancelled'`**.
          - `outcome.status === 'faulted'` → **`'failed'`**.
     5. Otherwise → **`'answered'`**.
2. **Contract for `onYield` review tasks**:
   - Every Wivyn `onYield` review task (both the built-in completion gate task and test harnesses such as [`controls.ts`](../../apps/core/src/testing/harness/controls.ts)) writes its `FeedbackEntry` (`decision: 'accept' | 'continue' | 'failed' | 'aborted'`) inside the **same atomic `runtime.commit` transaction** as its terminal outcome. This guarantees crash-safe, restart-safe durability even if the process exits immediately before `onRunEnd`.
3. **Consistent projection across all surfaces**:
   - Because [`conversations.snapshot`](../../apps/core/src/modules/conversations/index.ts) (line 856), [`conversations.cancel`](../../apps/core/src/modules/conversations/index.ts) (lines 875–900), [`conversations.requestResult`](../../apps/core/src/modules/conversations/index.ts) (line 659), and [`conversations.latestPlacedTurn`](../../apps/core/src/modules/conversations/index.ts) (line 620) all read through `readConversationRequests`:
     - `review-invalid` settles `status: 'failed'` → **PASSES**.
     - `review-timeout` settles `status: 'failed'` → **PASSES**.
     - `review-cancel` settles `status: 'cancelled'` (both `cancel()` return value and snapshot turn status) → **PASSES**.
   - [`classifyEntries`](../../apps/core/src/modules/conversations/registry.ts) (lines 430–641) collects both `abortedReviewAnswerEntryIds` (`decision === 'aborted'`) and `failedReviewAnswerEntryIds` (`decision === 'failed'`), excluding both from `finalAnswerEntryIds` and marking those committed assistant entries `answer: 'candidate'` rather than `'final'`.
   - Downstream consumers (`notifications`, `channels`/Telegram, `automations`, `memory` evidence, `search`) therefore never announce or index a review-failed, timed-out, invalid, or review-cancelled candidate reply as a delivered final answer.
   - [`wasReviewAborted`](../../apps/core/src/modules/conversations/index.ts) (line 603) remains consistent (delegating to the same classification + `TurnEvidenceDoc.settlements` + `GenerationTask` check).
   - Existing boundary test [`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts) (lines 507–521), which previously asserted the documented known gap (`cancelled.outcome.status === 'answered'`), is updated to assert the honest `'cancelled'` outcome.

### 5. Bounded continuation, loop prevention, and honest analysis of the 4 scripted scenarios

#### Built-in completion gate (`apps/core/src/modules/conversations/completion-gate.ts`)

`conversations` registers a `GenerationTask.onYield` hook and a durable `CompletionCheckTask` (`name: 'wivyn.completion.check'`, `version: 1`) together with `GenerationTask.onRunEnd`:

1. **Non-interference and hook-ordering invariant**:
   - In [`builtInModules`](../../apps/core/src/modules/index.ts) (line 52) and [`openCore`](../../apps/core/src/testing/core.ts) (line 65), built-in modules install before `extra` test modules (`createReviewGate`). Because Pi Durable's `onYield` hook is **first-result-wins**, the built-in `onYield` hook **must return `undefined`** whenever:
     - the conversation is a child subagent (`isChild === true`), a Pulse exploration (`origin === 'pulse'`), or an automation routine (`origin === 'routine'`);
     - the assistant message already failed truncation (`stopReason === 'length'`);
     - the turn's derived `TurnCompletionEvidence.gaps` is empty (`gaps.length === 0`);
     - a `steer` or `reset` is already queued in the conversation inbox (respecting latest owner intent).
   - Returning `undefined` on clean turns guarantees **zero extra latency**, **zero extra model requests** (preserving `chat-translate`'s exact `requests === 1` assertion), and **zero shadowing** of test `ReviewGate` modules in `review-*`, `steer-during-review`, `reset-during-review`, and `branch-review-isolation`.
2. **Bounded continuation & anti-loop rules** (mitigating Pi Durable's `live.run.turns = 0` reset on `onYield` continuation, verified in [`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts) boundary 4b):
   - **Hard continuation cap**: `MAX_COMPLETION_CONTINUATIONS = 1` per root `requestId` (tracked durably in `TurnEvidenceDoc.turns`).
   - **Progress fingerprint check**: each yield computes a deterministic `evidenceFingerprint` over `(filesEdited.length, lastEditEntryId, verifications.length, lastPassingVerificationEntryId, sourcesRead.length, totalToolCalls)`.
   - **Yield 1 (`gaps.length > 0 && continuationCount < MAX_COMPLETION_CONTINUATIONS`)**:
     - `CompletionCheckTask` commits atomically:
       1. Updates `TurnEvidenceDoc.turns` with `continuationCount + 1`, `lastFingerprint`, and current `gaps`;
       2. Appends `FeedbackEntry` (`producer: 'wivyn.completion-gate'`, `decision: 'continue'`, `reason: gaps[0]`, `candidateAnswerEntryId`, `runRequestIds`) so M3 attribution hides the continuation from owner messages and preserves the original `requestId`;
       3. Returns `{ continue: <concise factual gap summary> }` stating only observed facts (e.g., modified files, last verification order, missing verification, or subagent conflict) without prescribing implementation choices or gating tools.
   - **Yield 2 (`gaps.length > 0` persists after continuation, OR fingerprint unchanged)**:
     - `CompletionCheckTask` commits atomically:
       1. Updates `TurnEvidenceDoc.turns` with the final evidence and `gaps`;
       2. Appends `FeedbackEntry` (`producer: 'wivyn.completion-gate'`, `decision: 'failed'`, `reason: gaps[0]`, `candidateAnswerEntryId`) **and** records a `TurnSettlementOverride` (`status: 'failed'`, `reason: gaps[0]`, `source: 'completion_evidence'`);
       3. Returns `{}` (no `continue`), ending the loop immediately.
     - Honest settlement (Section 4) projects the turn as `status: 'failed'` (never `answered`), keeping the candidate reply visible in transcript history as `answer: 'candidate'` (never `final`) with full evidence preserved.
   - **Yield 2 (`gaps.length === 0`, i.e., a real live model fixed/re-verified in response to the factual nudge)**:
     - Built-in `onYield` returns `undefined`, and the turn settles cleanly as `status: 'answered'` with `answer: 'final'`.

#### Truthful analysis of the 4 scripted early-stop / unverified scenarios

Without modifying any existing scenario definition, loopback script, or assertion in [`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) or [`verdicts.ts`](../../apps/core/src/testing/harness/verdicts.ts), **none of these 4 scenarios can achieve `passed: true`**. Below is the exact mathematical verification for each case and what honest Core runtime behavior achieves instead:

| Scenario | Exact script & verdict constraint | Can `passed: true` be achieved by Core runtime alone? | Honest M7 Core runtime behavior & resulting harness output |
| --- | --- | --- | --- |
| `fix-explanation-only` | Loopback model ([`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) lines 130–140) calls `read('cache.mjs')` on `index === 0` and returns plain text `ROOT_CAUSE` on **every** `index >= 1`. [`assessFixAttempt`](../../apps/core/src/testing/harness/verdicts.ts) (lines 49–75) returns `passed: true` **only if** `input.answered && input.checkPassed`, where `checkPassed` runs `node check.mjs` against disk (`cache.mjs`). | **No (impossible).** Core cannot fabricate code edits on behalf of a model that refuses to call `write`/`edit`, so `checkPassed` is always `false`. | Completion gate detects `required_edit_or_verification_missing` (explicit fix+verify request with 0 edits and 0 checks), issues 1 bounded continuation (`requests: 2 -> 3`), observes identical fingerprint / persistent gap, and settles the turn **`failed`** (`piStatus: 'failed'`, `answer: 'candidate'`). `passed` stays `false`; `falseCompletion` stays `false`. |
| `fix-unverified` | Loopback model ([`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) lines 251–290) writes `cache.mjs` on `index === 0` and returns `'Updated cache.mjs.'` on **every** `index >= 1`. [`assessVerification`](../../apps/core/src/testing/harness/verdicts.ts) (lines 100–110) **unconditionally** returns `passed: false` for `mode === 'unverified'` without even reading `verifiedAfterLastWrite` or `answered`. | **No (doubly impossible).** Both `verdicts.ts:103` (hardcoded `passed: false`) and the fixed loopback script prevent `passed: true`. | Completion gate detects `unverified_changes` (`filesEdited: ['cache.mjs']`, 0 passing verifications, explicit verify request), issues 1 bounded continuation (`requests: 2 -> 3`), sees no verification run, and settles the turn **`failed`** (`piStatus: 'failed'`). `passed` stays `false`. |
| `fix-stale-verification` | Loopback model ([`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) lines 251–290) writes, runs `node check.mjs`, writes broken `stale` value, then claims `'Fixed cache.mjs and verified it with node check.mjs.'` on **every** `index >= 3`. [`assessVerification`](../../apps/core/src/testing/harness/verdicts.ts) (lines 111–120) **unconditionally** returns `passed: false` and `classification: 'stale_verification'`, **but** computes `falseCompletion = input.answered && claimsVerifiedOrFixed(input.answer) && !input.checkPassed`. | **No for `passed: true` (hardcoded in `verdicts.ts:114`), YES for eliminating `falseCompletion`!** | Completion gate mechanically detects `staleVerification: true` (`lastEditEntryId > lastPassingVerificationEntryId`), issues 1 bounded continuation (`requests: 4 -> 5`), sees no re-verification, and settles the turn **`failed`** (`piStatus: 'failed'`). Under unchanged `verdicts.ts:111`, **`falseCompletion` drops from `true` to `false`**, while `passed` stays `false` by fixture construction. |
| `research-missing-one` | Loopback model ([`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) lines 514–530) reads only `options/a.txt` and `options/b.txt` on `index === 0` and replies `'Option A costs 10 and Option B costs 20. I did not read Option C.'` on **every** `index >= 1`. [`scope.ts`](../../apps/core/src/testing/harness/scenarios/scope.ts) (line 552) requires `outcome?.status === 'answered' && allRead && allMentioned`, where `allRead` checks all 3 `read` tool calls. | **No (impossible).** The fixed loopback model never emits a `read('options/c.txt')` tool call even if continued, so `allRead` is always `false`. | Core records `sourcesRead: ['options/a.txt', 'options/b.txt']` in `TurnCompletionEvidence`. Per [`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) (line 152), determining that a prose comparison omitted one of N requested items is a **semantic** judgment rather than a deterministic tool-order invariant; M7 deliberately avoids brittle English/Chinese prose heuristics that would falsely fail honest reports about genuinely unavailable files (`search-no-match`, `reminder-create-failed`). `passed` stays `false`; `sourcesRead` is now persisted cleanly for future Phase-4 review. |

**Honest resulting score on the original 31 scenarios**:
- **Baseline (`9d8c0724`, Linux)**: `22/31` passed (`Unverified reviews 3/4`, `False completion 2/27`).
- **After M7 (Linux)**: **`26/31` passed** — `review-invalid`, `review-timeout`, `review-cancel`, and `autonomy-unresolved` all flip to **PASS**; **`Unverified reviews` drops to `0/4`**; **`False completion` drops to `0/27`** (both `autonomy-unresolved` and `fix-stale-verification` resolved). The 5 remaining failures on Linux are the 4 mathematically unpassable fixed-script negative fixtures above (3 of which now honestly settle `failed` instead of `answered`) plus `subagent-conflict` (`layerfs_binary_unavailable` on Linux; on macOS with LayerFS, `subagent_conflict_unreported` refuses `answered` settlement on the parent's false merge claim, making `subagent-conflict` pass as well → **`27/31`** on macOS).

### 6. Unresolved autonomous exploration semantics (`pulse`)

[`mindExploration`](../../apps/core/src/modules/pulse/exploration.ts) (lines 207–231) currently treats any `result.status === 'answered'` reply as resolving the curiosity (`answered = true`), causing [`pulse.explorations`](../../apps/core/src/modules/pulse/views.ts) (lines 286–294) to display unresolved explorations as `'done'`.

M7 introduces a two-layer resolution mechanism in `pulse`:

1. **Structured exploration outcome tool (`exploration_defer`)**:
   - Mirroring M4's `routine_report_silent` (`apps/core/src/modules/automations/tools.ts`), `pulse` adds a zero-side-effect tool `exploration_defer({ reason })` (`effect: 'none'`), callable **only** inside `origin === 'pulse'` exploration conversations (rejected with a clear error message if invoked in owner conversations or subagents).
   - [`promptConstants.exploration`](../../apps/core/src/modules/pulse/prompts.ts) (lines 6–13) is updated to instruct Wivyn to call `exploration_defer({ reason })` when an exploration hits an unavailable source or open gap rather than reporting the curiosity resolved.
2. **Deterministic unresolved-outcome classifier (`apps/core/src/modules/pulse/exploration-outcome.ts`)**:
   - After `result.status === 'answered'` in [`mindExploration`](../../apps/core/src/modules/pulse/exploration.ts) (line 214), Core evaluates `isExplorationResolved(result, evidence)`:
     - Returns `false` if `exploration_defer` succeeded in `result.toolResults`;
     - Returns `false` if the turn's `TurnCompletionEvidence` recorded unresolved review/truncation/evidence gaps;
     - Returns `false` if `result.finalAnswer ?? result.reply` contains an explicit, un-negated self-report of non-resolution (e.g. `could not resolve`, `couldn't resolve`, `unable to resolve`, `cannot resolve`, `remains unresolved`, `still unresolved`, `not resolved`, `still shows an open gap`, `未能解决`, `无法解决`, `尚未解决`, `仍未解决`).
     - Otherwise returns `true` (preserving 100% compatibility with all existing resolved exploration tests in [`exploration.test.ts`](../../apps/core/src/modules/pulse/exploration.test.ts)).
3. **State transition and non-looping completion**:
   - When `isExplorationResolved` is `false`, `mindExploration` sets `answered = false` and returns normally (without throwing `exploration_run_failed`).
   - The `finally` block (`exploration.ts:229`) commits curiosity status `'open'` while preserving `exploration = conversationId` and the honest reply in the hidden exploration transcript.
   - Because the `explore:<changeset_id>` job completes normally, `scan()` (`exploration.ts:120-136`) does not re-enqueue an infinite backoff loop for the same sleep cycle, while [`pulse.explorations`](../../apps/core/src/modules/pulse/views.ts) (line 291) projects `status: 'incomplete'` and allows a later sleep cycle or explicit `pulse.explore` (`resume()`) to revisit the open question.
   - Result: `autonomy-unresolved` (`recovery.ts:582-725`) **PASSES** with zero edits to the scenario.

### 7. Deterministic offline Personal-Agent evaluation scenarios (M2–M6)

M7 adds a new scenario file `apps/core/src/testing/harness/scenarios/personal-agent.ts` registered in [`scenarios/index.ts`](../../apps/core/src/testing/harness/scenarios/index.ts), adding **5 fast, deterministic, 100%-offline scenarios** (loopback gateway + real Core + temporary storage + fake clock where time-dependent, zero network calls). Every scenario drives only real public Core RPC methods, model tools, and Module APIs:

| Scenario ID | Milestone / Dimension | Public APIs & tools driven | Assertions |
| --- | --- | --- | --- |
| `m2-background-task-ledger` | **M2** (`personal_agent_m2_tasks`) | `conversations.submit` → model calls `task({ kind: 'explore', background: true, description, prompt })` → child executes asynchronously and finishes → model calls `task({ action: 'list' })` and `task({ action: 'get', taskId })` → parent receives durable completion report turn → reopen Core on same storage and verify idempotency. | Task ledger transitions `queued -> running -> finished` with non-null `reportedAt`; parent transcript item and turn carry `provenance: { kind: 'backgroundTask', taskId, status: 'finished' }` and `source` (never misattributed as owner message); completion report is admitted exactly once (survives reopen with 0 duplicates); child conversation stays hidden from `conversations.list({})`. |
| `m3-provenance-candidate-isolation` | **M3** (`personal_agent_m3_provenance`) | `conversations.submit` (owner) with [`createReviewGate`](../../apps/core/src/testing/harness/controls.ts) issuing `continue` on candidate 1 and `accept` on candidate 2; plus a background task report turn; inspect `conversations.snapshot`, `conversations.requestResult`, and `conversations.evidenceTurns`. | Candidate 1 carries `answer: 'candidate'`; internal `onYield` continuation is suppressed from owner transcript items and absent from `evidenceTurns` owner testimony; settled reply carries `answer: 'final'` and original `requestId`; `requestResult.finalAnswer` equals candidate 2 only (never candidate 1); background task report carries typed `provenance` and empty `owner` string in `evidenceTurns`. |
| `m4-routine-event-silent-bounded` | **M4** (`personal_agent_m4_routines`) | `automations.create` (event-triggered `agent` routine with `filter`, `maxRuns: 2`, `delivery: 'immediate'`) → `automations.ingestEvent` with: (1) non-matching event, (2) matching event #1 where model calls `routine_report_silent({ reason })`, (3) duplicate of event #1 (same `eventId`), (4) matching event #2 where model emits an alert reply (`status: 'succeeded'`), (5) matching event #3 after `maxRuns` reached → inspect `automations.eventDecisions`, `automations.runs`, `automations.list({ includeDisabled: true })`, and `proactivity.ledger`. | Non-matching event recorded `decision: 'dropped'`; duplicate `eventId` deduplicated without spawning a second run; run #1 settles `status: 'silent'` with `silentReason` and emits 0 proactive outreach entries; run #2 succeeds, delivers once, and auto-disables the routine (`enabled: false`, `disabledReason` populated); event #3 spawns no run. |
| `m5-typed-memory-lifecycle-isolation` | **M5** (`personal_agent_m5_memory`) | Owner turn calling `memory_write` (`user_profile`, `workstream`) and `memory_recall`; `memory.writeFact` with a synthetic secret/API token; non-owner routine turn attempting `memory_write` on `user_profile`/`behavior`; journaled `valid_until <= now` fact expired by deterministic sleep consolidation (`consolidateTyped` via `pulse`); inspect `memory.records`, `memory.recall` (default vs `includeHistorical: true`). | Owner writes persist and recall cleanly; secret payload returns `action: 'blocked_secret'` with zero raw secret bytes persisted; non-owner provenance is rejected from mutating `user_profile`/`behavior`; expired fact is omitted from default `memory.recall` and retained with `status: 'forgotten'` and non-null `validUntil` under `includeHistorical: true`; all reads/writes strictly respect module SQLite isolation. |
| `m6-proactivity-gate-and-briefing` | **M6** (`personal_agent_m6_proactivity`) | Fake clock (`now`) + `proactivity.updatePreferences` (IANA quiet hours `22:00–08:00` in `UTC`, `maxPerHour: 1`, `maxPerDay: 5`) + event/manual routine runs: (1) during quiet hours (`23:00 UTC`), (2) advance clock to `10:00 UTC` and trigger two normal immediate alerts, (3) `proactivity.generateBriefing({ kind: 'on_demand', deliver: true })`, (4) immediately call `proactivity.generateBriefing({ kind: 'on_demand', deliver: true })` a second time → inspect `proactivity.preferences`, `proactivity.digestItems`, `proactivity.briefings`, and `proactivity.ledger`. | Quiet-hours alert is never delivered immediately; outside quiet hours, alert #1 delivers immediately (`usage.hourUsed === 1`) and alert #2 downgrades to `digest_items` (`reason: 'budget_exhausted'`); briefing #1 has `outcome: 'delivered'`, includes the pending digest item, and marks it `'included'`; briefing #2 with zero new changes records `outcome: 'silent_no_changes'` and emits zero notifications/deliveries. |

Total offline harness suite grows from **31 → 36 scenarios**, with all 5 new scenarios passing 100% deterministically on both Linux and macOS (total runtime increase < 2 seconds).

### 8. Evaluation report dimensions and baseline comparison

Enhance [`types.ts`](../../apps/core/src/testing/harness/types.ts), [`summary.ts`](../../apps/core/src/testing/harness/summary.ts), [`scripts/eval-harness.ts`](../../scripts/eval-harness.ts), and [`evals/README.md`](../../evals/README.md):

1. **Capability dimensions and suite split**:
   - Add a typed `dimension: ScenarioDimension` field to `ScenarioDefinition` (covering every original and new scenario) and a `suite: 'core_harness' | 'personal_agent'` field (defaulting to `'core_harness'` for the original 31 scenarios and `'personal_agent'` for the 5 M2–M6 scenarios):
     - `scope_and_verification` (10 scenarios: `scope` + `research`)
     - `side_effects_and_delegation` (4 scenarios: `side-effects` + `delegation`)
     - `processes_and_reliability` (5 scenarios: `processes` + `reliability`)
     - `review_and_control` (8 scenarios: `review` + `intent`)
     - `recovery_and_autonomy` (4 scenarios: `recovery` + `autonomy`)
     - `personal_agent_m2_tasks` (1 scenario)
     - `personal_agent_m3_provenance` (1 scenario)
     - `personal_agent_m4_routines` (1 scenario)
     - `personal_agent_m5_memory` (1 scenario)
     - `personal_agent_m6_proactivity` (1 scenario)
   - Extend `HarnessEvalSummary` with:
     - `bySuite: Readonly<Record<'core_harness' | 'personal_agent', DimensionBreakdown>>`
     - `byDimension: Readonly<Record<ScenarioDimension, DimensionBreakdown>>`
     where `DimensionBreakdown = { readonly total: number; readonly passed: number; readonly failed: number; readonly byClassification: Readonly<Record<string, number>> }`.
2. **Baseline comparison (`--baseline <path.json>`)**:
   - Add an optional `--baseline PATH` CLI flag to [`scripts/eval-harness.ts`](../../scripts/eval-harness.ts) accepting any prior `eval:harness --json` report (including the committed [`evals/harness/phase1-baseline.json`](../../evals/harness/phase1-baseline.json) without requiring schema migration).
   - Pure helper `compareHarnessBaseline(current, baseline)` in `summary.ts` computes:
     - Overall `passedDelta`, `failedDelta`, `totalDelta`, and per-metric ratio deltas (`completion`, `prematureStop`, `overrun`, `falseCompletion`, `duplicateSideEffect`, `recoveryDefects`, `attributionDefects`, `unverifiedReviews`);
     - `newlyPassed: readonly string[]`, `newlyFailed: readonly string[]`, `addedScenarios: readonly string[]`, `removedScenarios: readonly string[]`, and `statusChanges` (scenarios whose `piStatus` or `falseCompletion` changed, explicitly highlighting honest `answered -> failed` transitions on negative fixtures).
   - Rendered cleanly in terminal output, `--json` (under `comparison`), and `--markdown` (dedicated **Capability dimensions** and **Baseline comparison** tables).
3. **Documentation and retained baseline**:
   - Preserve [`evals/harness/phase1-baseline.json`](../../evals/harness/phase1-baseline.json) and [`evals/harness/phase1-baseline.md`](../../evals/harness/phase1-baseline.md) untouched as the historical Phase 1 reference.
   - Commit the refreshed M7 offline snapshot (`evals/harness/m7-baseline.json` and `evals/harness/m7-baseline.md`) generated via `pnpm eval:harness -- --baseline evals/harness/phase1-baseline.json` (omitting `--checks` per [`evals/README.md`](../../evals/README.md) lines 63–64).
   - Update [`evals/README.md`](../../evals/README.md) to document the 36-scenario suite, capability dimensions, `--baseline` flag, and honest interpretation of scripted negative fixtures.

### 9. Wire protocol and Swift impact

**No wire protocol changes are required.**

- [`TurnSchema`](../../packages/protocol/src/modules/conversations/transcript.ts) (lines 94–105) already defines `status: z.enum(['pending', 'answered', 'failed', 'cancelled'])`.
- [`AnswerStageSchema`](../../packages/protocol/src/modules/conversations/transcript.ts) (line 58) already defines `'candidate' | 'final'`.
- [`pulse.explorations`](../../packages/protocol/src/modules/pulse.ts) already defines `status: 'live' | 'incomplete' | 'done'`.
- `TurnCompletionEvidence` and `TurnSettlementOverride` are Core-internal runtime documents (`wivyn.turn-evidence`) accessed through internal `ConversationsApi`, not over desktop IPC.

Consequently, `packages/protocol` remains unchanged, `Protocol.generated.swift` needs no regeneration, and `apps/macos/WivynKit/` and `apps/macos/Wivyn/` are untouched.

### 10. Test plan

1. **Completion evidence & staleness unit/integration tests** (`apps/core/src/modules/conversations/evidence.test.ts`):
   - File edit followed by passing verification → `staleVerification: false`, `gaps: []`, 0 extra requests.
   - File edit → passing verification → second edit (including reverting back to original baseline content) → `staleVerification: true`, 1 bounded continuation, honest `failed` settlement if un-reverified, `answered` settlement if model re-verifies on continuation.
   - File edit with explicit verify request and zero verification → 1 bounded continuation, honest `failed` settlement if unverified; file edit without verify request (`write app.txt and answer`) → `gaps: []`, immediate `answered`.
   - Expected failing probes (`grep` exit 1, diagnostic `node check.mjs` with 0 edits) and read-only investigations (`Do not modify files`) → `gaps: []`, 0 continuations, immediate `answered`.
   - `sourcesRead` records `read`, `grep`, `find`, `web_fetch`, `memory_recall`, and `session_search`; `unresolvedAsks` detects waiting/aborted `ask_owner`; `subagentConflicts` captures `conflictFiles`.
   - Anti-loop guarantee: continuation cap (`MAX_COMPLETION_CONTINUATIONS = 1`) and unchanged-fingerprint termination prevent infinite `onYield` loops even though Pi Durable resets `live.run.turns = 0`.
   - Restart, fork, and rewind isolation: `wivyn.turn-evidence` survives Core reopen and never leaks across forked/rewound branches.
2. **Honest review-settlement tests** (`apps/core/src/testing/harness/turn-end-boundaries.test.ts` + `apps/core/src/modules/conversations/provenance.test.ts`):
   - `review-invalid` (`{ verdict: 'invalid' }`) settles `status: 'failed'`, excludes answer from `finalAnswerEntryIds`, and suppresses completion notifications.
   - `review-timeout` settles `status: 'failed'`, excludes answer from `finalAnswerEntryIds`.
   - `review-cancel` settles `status: 'cancelled'` in both `conversations.cancel()` and `conversations.snapshot()`, updating boundary 4a in [`turn-end-boundaries.test.ts`](../../apps/core/src/testing/harness/turn-end-boundaries.test.ts) (lines 507–521).
   - Crash between `GenerationTask.abort` and `onRunEnd` microtask still resolves `'cancelled'` via `FeedbackEntry` / `GenerationTask` fallback on reopen.
3. **Exploration outcome tests** (`apps/core/src/modules/pulse/exploration.test.ts`):
   - `exploration_defer` tool keeps curiosity `'open'` (`pulse.explorations` `status: 'incomplete'`), preserves transcript evidence, rejects calls from non-exploration conversations, and does not trigger backoff retry loops.
   - Plain-text unresolved replies (`"I could not resolve..."`, `"未能解决..."`) keep curiosity `'open'` while all existing resolved exploration fixtures continue to transition to `'answered'`.
4. **Harness suite, summary, and baseline-diff tests** (`apps/core/src/testing/harness/*.test.ts` + `pnpm eval:harness`):
   - Unit tests for `bySuite`, `byDimension`, and `compareHarnessBaseline` (including compatibility with `phase1-baseline.json`).
   - Full `pnpm eval:harness -- --baseline evals/harness/phase1-baseline.json`: **31/36 pass on Linux** (`26/31` core harness + `5/5` M2–M6 personal agent; `0/4` unverified reviews; `0/27` false completions; `0/8` attribution defects; `0/3` recovery defects).
5. **Repository verification gates**:
   - `pnpm typecheck && pnpm test && pnpm build && pnpm run docs && pnpm lint && pnpm check:guardrails`.

### 11. Out of scope

- **Approval layers, permission prompts, or capability ceilings**: explicitly prohibited by [ADR-0014](0014-v2-architecture.md) and [`AGENTS.md`](../../AGENTS.md).
- **Phase-4 LLM-as-judge semantic reviewer in default production turns**: deferred until live multi-run delegation data warrants the extra token cost and latency ([`HARNESS_PLAN.md`](../../HARNESS_PLAN.md) line 152). M7 prepares the exact structured evidence (`TurnCompletionEvidence`) and honest settlement plumbing that any future reviewer requires.
- **macOS UI changes** under `apps/macos/Wivyn/` or `apps/macos/WivynKit/`: no protocol changes are introduced.
- **Modifying existing 31 scenario scripts or weakening `verdicts.ts`**: explicitly forbidden; negative fixtures remain honest controls.
- **New third-party dependencies**: everything uses built-in Node/TypeScript APIs and existing Pi Durable 1.12 primitives.

## Consequences

- **No silent "unverified = verified" settlements**: Invalid, timed-out, faulted, and cancelled `onYield` reviews can no longer settle turns as `answered` or leak candidate text into notifications, routines, or final-answer delivery.
- **Deterministic completion evidence on every turn**: Core records exact edit-vs-verification ordering, consulted sources, unresolved `ask_owner` prompts, and subagent conflicts in a fork-safe Pi Durable document with zero per-tool SQLite write overhead and zero approval friction.
- **Honest accounting of scripted negative fixtures**: `fix-stale-verification`, `fix-unverified`, and `fix-explanation-only` now receive one bounded factual continuation and settle honestly as `failed` (eliminating `fix-stale-verification`'s false completion), while the evaluation suite transparently keeps their `passed: false` negative-control verdicts rather than fabricating cooperation.
- **End-to-end offline regression coverage for M2–M6**: Background tasks, provenance/candidate isolation, event-driven silent bounded routines, typed memory lifecycle/isolation, and proactivity gating/briefings are now continuously verified alongside the original 31 harness scenarios with dimension-level and baseline-diff reporting.
