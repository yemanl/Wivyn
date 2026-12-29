# ADR-0038: Keep long-running context coherent with post-compaction working state, restorable tool-result offloading, and cache-stable prompt layout

> **Proposed** (draft for owner review, not yet accepted) Make context engineering the first harness milestone (M9): after every compaction re-surface the conversation's working state (todo list, active plan, running background tasks and processes, recently read files) as one bounded tail reminder; clear old large tool results from model context only by replacing them with a restorable pointer; spill truncated connector and web output to files instead of dropping it; move volatile connector health and process lists out of system prompt sections; tell the model its context budget; and prove it with offline `pnpm eval:harness` scenarios — with zero approval layers, zero new SQLite databases, and no compatibility layers.

## Context

M1–M8 made Wivyn's settlement, provenance, routines, memory, proactivity, completion evidence and connectors reliable ([ADR-0031](0031-background-task-ledger.md) – [ADR-0037](0037-connectors-and-dynamic-tools.md)). The next phase is harness capability work: subagents, code mode and context engineering. Context is the shared substrate: subagent reports, connector output and future code-mode output all land in the same window, so long delegations degrade first through context, not through missing tools.

Current behavior on `main` (`2b87b084`):

1. **Compaction summarizes but does not restore working state.** Pi Durable 1.12.0 compacts automatically with thresholds scaled per model ([`models/context.ts`](../../apps/core/src/modules/models/context.ts)). Wivyn's `beforeCompact` ([`pulse/compaction.ts`](../../apps/core/src/modules/pulse/compaction.ts)) writes a provenance-labeled, structured checkpoint (Goal; Constraints; Progress; Key decisions; Next steps; Critical context). The todo list lives in `TodoDoc` ([`todo/index.ts`](../../apps/core/src/modules/todo/index.ts)), but `section('todo')` renders only a static guide, so after compaction the model sees the list only if the summary happened to keep it. The same holds for the active plan, running background tasks ([ADR-0031](0031-background-task-ledger.md)) and recently read files. Anthropic reports that Claude Code continues from a compaction summary *plus the five most recently accessed files*, and Manus keeps rewriting its todo list so the plan stays in recent attention.
2. **No light-touch tool-result clearing.** Old, large tool results stay verbatim until a full summary compaction. Anthropic calls clearing old tool results "one of the safest lightest touch forms of compaction". Pi exposes `beforeRequest` (replace the messages of one request) and `ContextEdit` (omit or replace one entry's model contribution) for this.
3. **Some truncation is irreversible.** Pi `bash` keeps the last 2,000 lines / 50 KB and saves the full output to a temp file. `connector_call` caps output at 32,000 chars ([`mcp/call.ts`](../../apps/core/src/modules/mcp/call.ts)) and `web_fetch` clips at `MAX_TEXT_CHARS` (40,000, [`web/html.ts`](../../apps/core/src/modules/web/html.ts)) with a note but no file. Manus requires compression to be *restorable*.
4. **Volatile system sections.** The `mcp` catalog section prints each connector's live health (`renderConnectorCatalogSection`, [`mcp/tools.ts`](../../apps/core/src/modules/mcp/tools.ts)), and the `processes` section lists running jobs ([`processes/index.ts`](../../apps/core/src/modules/processes/index.ts)). Each change rewrites prompt text near the front. Manus names prefix stability as the main lever for KV-cache hit rate.
5. **No budget signal.** The model is not told how full its window is, so it cannot offload, delegate or wrap up before compaction. [`observability.inspect`](../../apps/core/src/modules/observability/inspect.ts) already computes occupancy and cache breaks, but only for the app.

Invariants preserved from [`AGENTS.md`](../../AGENTS.md): Pi Durable stays the only runtime; no approval or permission layers; no plugin manager; no compatibility layers (replace behavior directly and update callers); no new SQLite database; frontend unimportant, Telegram low priority.

## Decision

Milestone M9 adds a Core-owned context policy in four parts. It changes what the model sees, never what is stored: transcripts, evidence and rewind keep full history.

### 1. Post-compaction working-state reminder

1. Add a `wivyn.context-state` entry kind, appended by Core at the turn boundary right after a `pi.compaction` entry is placed (detected from the conversation view; idempotent per compaction entry id, including after restart).
2. The reminder is rendered deterministically, with no model call, from existing state:
   - the current todo list with statuses (`TodoDoc`);
   - the active plan text when plan mode produced one (`PlanDoc.ready`);
   - background tasks of this conversation that are `queued`/`running`, plus finished ones whose report has not yet been admitted (`tasks.sqlite` via `TaskApi.listTasks`);
   - running background processes (`processes` table);
   - the paths of the five most recently read or edited files in this conversation, taken from M7 turn evidence / `changes` records, paths only, never contents;
   - the original delegation text of the active request when it is no longer verbatim in the kept window.
3. Hard budget: at most 1,200 estimated tokens, allocated in the order above; overflow lines say how to read the rest (`task({ action: "list" })`, `read`).
4. Placement is at the tail, after the summary and kept recent turns, so the cached prefix up to the compaction point is untouched. The reminder is labeled as internal context (M3 provenance), never as an owner message, and is excluded from memory evidence and titles like other internal feedback ([ADR-0032](0032-feedback-provenance.md)).
5. The same reminder is not repeated on later turns; the todo list continues to be visible through `todo_write` results. A second compaction produces a new reminder tied to the new compaction entry.

### 2. Restorable tool-result clearing

1. Before each request, when estimated context exceeds a clearing threshold (default: halfway between the background-compaction start and the blocking threshold of the current model), Core replaces the model-visible content of old tool results with a short stub.
2. Eligible results: `toolResult` messages older than the most recent `keepRecentTokens` window, larger than 2,000 estimated tokens, from `read`, `bash`, `grep`, `find`, `web_fetch`, `connector_call`, `web_search` and `session_search`. Never cleared: owner messages, assistant text, tool errors, `todo_write`/`plan_ready` results, task reports, and anything in the recent window.
3. Each stub keeps the tool name, its subject (path, command, URL, connector/tool) and a restorable pointer: the original path for `read`, the bash spill file when Pi created one, or a spill file written by §3. Stub text: `[cleared: <tool> <subject>; full output at <path or "re-run <tool>">]`.
4. Mechanism: prefer persisted `ContextEdit` entries with `action: "replace"` so the decision is durable, replay-safe and visible to compaction labeling (which already honors edits). If Pi 1.12.0 offers no public way to append context edits outside its own tasks, fall back to `beforeRequest` rewriting computed deterministically from the same inputs; the implementation records which one was used.
5. Clearing never deletes stored entries; transcripts, `session_search`, rewind and evidence read the original content.
6. Clearing runs in batches at the threshold rather than every turn, so the prefix changes rarely (one cache break per batch instead of per request).

### 3. Restorable truncation for connector and web output

1. When `connector_call` or `web_fetch` truncates, write the full redacted text to `<dataDirectory>/tool-output/<conversationId>/<entry-key>.txt` and end the truncated result with `[full output saved to <path>; use read with offset/limit]`.
2. Connector output is spilled only after M8 redaction, so spill files never contain resolved secrets.
3. Files older than the conversation's retention are removed by the existing cleanup paths; no database.
4. `bash` keeps Pi's existing temp-file behavior unchanged.

### 4. Cache-stable prompt layout and budget signal

1. The `mcp` catalog section lists connector names, descriptions and tool counts only; live health moves to `connector_status` and M6 briefings. The `processes` section keeps its static guide; the running-job list moves into the §1 reminder and process tool results.
2. Audit the remaining sections (`schedule`, `proactivity`, `channels`, `feature_map`, `skills`) for per-turn or per-minute changes and record findings; only sections that change within a conversation without an owner action are moved.
3. Budget signal: when estimated occupancy passes 70% of the blocking threshold, append one short internal tail note per threshold crossing (70%, 85%): current occupancy, and the suggestion to write intermediate results to files, delegate broad exploration to `task`, or finish and report. It is internal provenance, bounded to ~60 tokens, and never shown as owner text.

### 5. Inspection

Extend `observability.inspect` with counts of cleared tool results, spill files, working-state reminders and budget notes for the conversation, so cache-break causes can be attributed to M9 actions. Protocol additions are optional read-only fields; if added, regenerate Swift types in the same change.

### 6. Test and eval plan

Unit and integration tests:

- reminder rendering: ordering, budget cap, internal provenance label, idempotence per compaction entry across restart;
- clearing eligibility: recent window, size floor, protected kinds, deterministic stubs, originals still readable through transcript and `session_search`;
- spill files: connector redaction applied before spill, path present in truncated output;
- prompt layout: catalog section text unchanged across connector health transitions;
- plan mode and subagent children: reminders and clearing apply to child conversations without leaking parent state.

Offline deterministic evals (`pnpm eval:harness`), new scenarios under a `personal_agent_m9_context` dimension:

1. `m9-compaction-restores-working-state`: script a multi-step task with a todo list and a running background task, force compaction, and assert the next loopback request contains the reminder with the todo statuses and the running task, labeled internal.
2. `m9-tool-result-clearing-restorable`: fill context with large tool results, cross the clearing threshold, and assert old eligible results are stubs with valid pointers, recent results are intact, and the stored transcript still holds the originals.
3. `m9-truncation-spill-and-stable-catalog`: a mock connector returns >32,000 chars; assert the spill file exists and matches the redacted full output; change connector health and assert the system catalog section bytes are unchanged.

Baseline: 32/37 today. Target after M9: all existing passing scenarios still pass, plus the new scenarios; record `evals/harness/m9-baseline.json` and `.md`. Content retention of compaction summaries (goal, open errors, plan) is measured as a follow-up with the live delegation runner, since the offline loopback cannot judge summary quality.

Verification: `pnpm typecheck && pnpm test && pnpm build && pnpm run docs`, `pnpm check`, `pnpm eval:harness -- --baseline evals/harness/m8-baseline.json`.

### 7. Out of scope

- Code mode (planned M10), subagent resume/steering/model routing and background project-bound general tasks (planned M11–M12).
- Changing the compaction summary prompt or Pi compaction thresholds, except as measurement follow-up.
- Model-written notes or memory changes; M5 typed memory stays as is.
- Protocol/UI redesign; frontend is rewritten later. Telegram unchanged.
- Any approval, permission or capability ceiling.

## Consequences

- Long delegations keep their plan, running work and recent files across compaction, which directly targets the "needs to be reminded to continue" failure mode from `HARNESS_PLAN.md`.
- Context grows more slowly between summary compactions, and every cleared or truncated result stays recoverable from a file or a re-read.
- Prompt prefixes change less often, which should improve cache hit rate; this is a claim to verify with `observability` cache-break data and `pnpm eval:cache`, not assumed.
- The model sees stubs and reminders it did not write; wording must make clear they are internal context, and evals check they are never attributed to the owner.
- Clearing trades one cache break per batch for fewer tokens; thresholds must be tuned on traces before tightening.
- If `ContextEdit` cannot be appended through public Pi APIs, the `beforeRequest` fallback is request-only and must be recomputed identically on retries and recovery.
