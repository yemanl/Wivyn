# ADR-0038: Keep long-running context coherent with post-compaction working state, restorable tool-result offloading, and cache-stable prompt layout

> **Accepted** Make context engineering the first harness milestone (M9), grounded in Pi Durable 1.12.0 / `pi-mono` and OpenAI Codex (`codex-rs`) patterns: after every compaction re-surface the conversation's working state (todo list, active plan, running background tasks and processes, recently read/modified files, and original delegation when trimmed) as a bounded internal tail reminder; clear old large tool results from model context via Pi's `beforeRequest` hook using restorable pointers while keeping stored transcripts intact; spill truncated `connector_call` (post-redaction) and `web_fetch` output to files using head+tail truncation; move volatile connector health and running-process lists out of system prompt sections for KV-cache stability; emit a bounded internal context-budget tail signal at 70%/85% occupancy; and prove every guarantee with deterministic offline `pnpm eval:harness` scenarios — with zero approval layers, zero new SQLite databases, and no compatibility layers.

## Context

M1–M8 made Wivyn's settlement, provenance, routines, memory, proactivity, completion evidence and connectors reliable ([ADR-0031](0031-background-task-ledger.md) – [ADR-0037](0037-connectors-and-dynamic-tools.md)). The next phase is harness capability work: subagents, code mode and context engineering. Context is the shared substrate: subagent reports, connector output and future code-mode output all land in the same window, so long delegations degrade first through context, not through missing tools.

Current behavior on `main` (`2b87b084`):

1. **Compaction summarizes but does not restore working state.** Pi Durable 1.12.0 compacts automatically with thresholds scaled per model ([`models/context.ts`](../../apps/core/src/modules/models/context.ts)). Wivyn's `beforeCompact` ([`pulse/compaction.ts`](../../apps/core/src/modules/pulse/compaction.ts)) writes a provenance-labeled, structured checkpoint (Goal; Constraints; Progress; Key decisions; Next steps; Critical context). The todo list lives in `TodoDoc` ([`todo/index.ts`](../../apps/core/src/modules/todo/index.ts)), but `section('todo')` renders only a static guide, so after compaction the model sees the list only if the summary happened to keep it. The same holds for the active plan, running background tasks ([ADR-0031](0031-background-task-ledger.md)), running processes, and recently read/modified files.
2. **No light-touch tool-result clearing.** Old, large tool results stay verbatim until a full summary compaction. Pi Durable 1.12.0 exposes `GenerationHooks.beforeRequest({ messages }, api, context)` (which replaces request messages for that provider call without mutating stored entries, and gives `HookApi` access to committed documents and transcript entries) as well as `ContextEdit` on `EntryRecord.edits`.
3. **Some truncation is irreversible.** Pi `bash` keeps the tail (2,000 lines / 50 KB) and saves full output to a temp file. `connector_call` caps output at 32,000 chars ([`mcp/call.ts`](../../apps/core/src/modules/mcp/call.ts)) and `web_fetch` clips at `MAX_TEXT_CHARS` (40,000, [`web/html.ts`](../../apps/core/src/modules/web/html.ts)) with a note but no spill file, and both use head-only clipping that drops trailing errors or totals.
4. **Volatile system sections.** The `mcp` catalog section prints each connector's live health (`renderConnectorCatalogSection`, [`mcp/tools.ts`](../../apps/core/src/modules/mcp/tools.ts)), and the `processes` section lists running jobs ([`processes/index.ts`](../../apps/core/src/modules/processes/index.ts)). Each change rewrites prompt text near the front and invalidates provider KV cache.
5. **No budget signal.** The model is not told how full its window is, so it cannot offload, delegate or wrap up before compaction. [`observability.inspect`](../../apps/core/src/modules/observability/inspect.ts) already computes occupancy and cache breaks, but only for the app.

### Lessons adopted from Pi and OpenAI Codex

- **Pi (`@earendil-works/pi-durable` 1.12.0 & `badlogic/pi-mono` `packages/coding-agent`)**:
  - `pi-mono/packages/coding-agent/src/core/compaction/utils.ts` deterministically extracts `read`/`write`/`edit` file operations from assistant tool calls (and nested codemode calls) and attaches `<read-files>` / `<modified-files>` to compaction boundaries so file working sets survive summarization.
  - `pi-durable/dist/harness/generation.js` runs `GenerationHooks.beforeRequest` before every request attempt (including retries and crash recovery) with `HookApi extends DocumentReader`, enabling deterministic, replay-safe, non-destructive request shaping without mutating transcripts.
  - `pi-durable/dist/tools/bash.js` spills truncated output to a temp file with exact path guidance for `read`/`grep`.
  - `pi-durable` already threads a stable `sessionId` (`ensureProviderSessionId`) for provider prompt-cache affinity.
- **OpenAI Codex (`openai/codex` `codex-rs`)**:
  - `codex-rs/core/src/compact.rs` (`build_compacted_history`) rebuilds post-compaction context by explicitly preserving pinned/retained working state alongside the structured summary rather than relying on the summarizer alone.
  - `codex-rs/utils/output-truncation/src/lib.rs` (`formatted_truncate_text`, `truncate_middle_chars`) uses **head + tail (middle) truncation** with original line/size counts so both leading headers/schemas and trailing errors/summaries survive.
  - `codex-rs/core/src/context/world_state/` keeps static system prompt prefixes strictly invariant and emits dynamic state only as bounded tail fragments, preserving prompt-cache hits.
  - `codex-rs/core/src/context/token_budget_context.rs` surfaces context-window occupancy/budget as runtime context rather than static system prompt text.

Invariants preserved from [`AGENTS.md`](../../AGENTS.md): Pi Durable stays the only runtime; no approval or permission layers; no plugin manager; no compatibility layers (replace behavior directly and update callers); no new SQLite database; frontend unimportant, Telegram low priority.

## Decision

Milestone M9 adds a Core-owned context policy in four parts. It changes what the model sees, never what is stored: transcripts, evidence and rewind keep full history.

### 1. Post-compaction working-state re-surfacing

1. **Deterministic file-operation extraction at compaction** (Pi-mono pattern): in [`pulse/compaction.ts`](../../apps/core/src/modules/pulse/compaction.ts), extract `read`, `write`, and `edit` paths from the compacted entries (and nested calls when present) and include bounded `<read-files>` / `<modified-files>` lists in the compaction boundary.
2. **Post-compaction working-state reminder**: when a conversation's active context begins with a `pi.compaction` entry, Core surfaces one bounded internal working-state block (persisted as a `wivyn.context-state` entry keyed idempotently to the compaction entry ID, or deterministically injected via `beforeRequest` right after compaction so it is replay-safe across restarts). It is rendered deterministically, with no model call, from existing durable state:
   - the current todo list with statuses (`TodoDoc`);
   - the active plan text when plan mode produced one (`PlanDoc.ready`);
   - background tasks of this conversation that are `queued`/`running`, plus finished ones whose report has not yet been admitted (`tasks.sqlite` via `TaskApi.listTasks`);
   - running background processes (`processes` state);
   - the paths of the five most recently read or edited files in this conversation (paths only, never contents);
   - the original delegation text of the active request when it is no longer verbatim in the kept window.
3. Hard budget: at most 1,200 estimated tokens, allocated in the order above; overflow lines say how to read the rest (`task({ action: "list" })`, `read`).
4. Placement is at the tail (never mutating the static system prefix). The reminder is explicitly labeled as internal context (M3 provenance: `[internal_context]`, never as an owner message) and is excluded from memory evidence and titles like other internal feedback ([ADR-0032](0032-feedback-provenance.md)).
5. Idempotent per compaction entry ID: the same reminder is not duplicated on subsequent turns after the same compaction; a subsequent compaction produces a fresh reminder tied to the new compaction entry.

### 2. Restorable tool-result clearing

1. Implemented in Core's `GenerationHooks.beforeRequest` hook (Pi Durable 1.12.0 native request-shaping hook), which runs deterministically before every provider request attempt (including retries and crash recovery) without mutating stored transcript entries.
2. When estimated active context exceeds the clearing threshold (default: halfway between the background-compaction start and the blocking threshold of the current model, or configurable for tests/evals), Core replaces the model-visible content of old eligible `toolResult` messages with a concise restorable stub.
3. Eligible results: `toolResult` messages older than the most recent `keepRecentTokens` window, larger than 2,000 estimated tokens (~8,000 chars), from `read`, `bash`, `grep`, `find`, `web_fetch`, `connector_call`, `web_search`, and `session_search`. Never cleared: owner messages, assistant text, tool errors (`isError: true`), `todo_write`/`plan_ready` results, task reports, and anything in the recent window.
4. Each stub preserves the tool name, its subject (path, command, URL, or connector/tool), original size, and a restorable pointer: the original file path for `read`, the spill file path when `bash`/`connector_call`/`web_fetch` wrote one, or `re-run <tool>`. Format: `[cleared: <tool> <subject> (<N> chars); full output at <path or "re-run <tool>">]`.
5. Clearing never deletes or mutates stored entries; transcripts, rewind, and completion evidence continue to read the complete original tool payloads, while `session_search` continues to index the original owner messages and final assistant answers unaffected by clearing.
6. Clearing is threshold-gated (batching at the threshold rather than rewriting every turn) to minimize prefix cache churn.

### 3. Restorable head+tail truncation with spill files for `connector_call` and `web_fetch`

1. Add a shared spill-and-truncate helper (combining Codex's head+tail middle truncation with Pi's spill-to-file pattern):
   - Keep both head and tail (default 60% head / 40% tail of the char budget) separated by a clear omission marker showing omitted chars/lines and original total size/lines.
   - Write the full text to `<dataDirectory>/tool-output/<conversationId>/<key>.txt` (using sanitized conversation ID and unique key, no SQLite table) and append `[full output saved to <path>; use read with offset/limit]`.
2. Wire into `connector_call` ([`mcp/call.ts`](../../apps/core/src/modules/mcp/call.ts)) **strictly after M8 secret redaction**, so spill files never contain resolved secrets.
3. Wire into `web_fetch` ([`web/html.ts`](../../apps/core/src/modules/web/html.ts) / [`web/index.ts`](../../apps/core/src/modules/web/index.ts)) so oversized fetched pages are head+tail truncated and restorable from disk.
4. `bash` keeps Pi's existing temp-file behavior unchanged.
5. Delete old lossy head-only clipping paths directly (no compatibility shims).

### 4. Cache-stable prompt layout and context-budget tail signal

1. **Static `mcp` catalog section**: `renderConnectorCatalogSection` ([`mcp/tools.ts`](../../apps/core/src/modules/mcp/tools.ts)) renders configured connector names, descriptions, and static guidance only — **no** live health status, latency, error strings, or dynamic counts that change across reconnects. Live health lives in `connector_status` and M6 briefings.
2. **Static `processes` section**: [`processes/index.ts`](../../apps/core/src/modules/processes/index.ts) renders only its static tool guide in the system prompt section; the live running-job list moves to the §1 working-state reminder and process tool outputs.
3. **Context-budget tail signal** (Codex `token_budget_context` pattern): in `beforeRequest`, estimate current context occupancy against the model's blocking compaction threshold. When occupancy crosses **70%** or **85%** (once per threshold band, or surfaced deterministically on the request tail without mutating the system prefix), append a concise internal tail note (~60 tokens, explicitly labeled internal context, never owner-attributed) reporting occupancy percentage and suggesting offloading intermediate outputs to files, delegating broad exploration to `task`, or wrapping up cleanly.

### 5. Inspection

Extend `observability.inspect` with lightweight M9 context diagnostics (counts of cleared tool results in the projected request, spill files for the conversation, working-state reminders, and current budget band) so operators and cache-evals can attribute context reductions and cache behavior cleanly. Keep protocol additions optional/backward-compatible; if `packages/protocol/` changes, run `pnpm swift` and update `apps/macos/` callers in the same change.

### 6. Test and eval plan

Unit and integration tests:

- working-state reminder: section ordering, 1,200-token cap, `[internal_context]` provenance label, idempotence per compaction entry across restart, file-op extraction (`read`/`write`/`edit`);
- tool-result clearing: recent window protection, size floor, protected tools & error results, deterministic stubs with valid pointers, complete original tool payloads preserved across stored transcript, completion evidence, and rewind, with `session_search` over owner and final-answer messages unaffected;
- spill & head+tail truncation: head + tail both preserved, M8 secret redaction applied **before** writing spill file, spill path included in truncated output for both `connector_call` and `web_fetch`;
- prompt layout: `mcp` catalog section bytes identical across `connected` / `degraded` / `error` / `needs_auth` health transitions; `processes` section bytes identical when processes start/stop;
- context-budget tail signal: triggers at 70% / 85% occupancy, labeled internal, never attributed to owner.

Offline deterministic evals (`pnpm eval:harness`), new scenarios under a `personal_agent_m9_context` dimension:

1. `m9-compaction-restores-working-state`: run a multi-step task with todos, active plan/recent files, and a running background task, trigger compaction, and assert the next provider request contains the working-state reminder with todo statuses, running task, and recent files, labeled internal (not owner).
2. `m9-tool-result-clearing-restorable`: fill context with large eligible tool results past the clearing threshold, and assert older eligible results are replaced with restorable stubs while recent results remain intact and the stored transcript retains full originals.
3. `m9-truncation-spill-and-stable-catalog`: a mock MCP connector returns >32,000 chars containing a configured secret; assert head+tail excerpt is returned, the spill file exists and contains the **redacted** full output (zero secret leak), and toggling connector health leaves the system catalog section bytes unchanged.
4. `m9-context-budget-signal`: push context occupancy above 70% / 85% of the blocking threshold and assert the request includes a concise internal `<context-budget>` tail note without owner attribution or system-prefix mutation.

Baseline: 32/37 today (core 26/31 + personal-agent 6/6). Target after M9: all existing passing scenarios still pass, plus all new M9 scenarios; record `evals/harness/m9-baseline.json` and `.md`.

Verification: `pnpm build`, `pnpm check`, `pnpm run docs`, `pnpm test`, `pnpm eval:harness -- --baseline evals/harness/m8-baseline.json`.

### 7. Out of scope

- Code mode (planned M10), subagent resume/steering/model routing and background project-bound general tasks (planned M11–M12).
- Changing Pi's built-in compaction algorithm or thresholds globally.
- Model-written notes or memory changes; M5 typed memory stays as is.
- Protocol/UI redesign; frontend is rewritten later. Telegram unchanged.
- Any approval, permission or capability ceiling.

## Consequences

- Long delegations keep their todos, plan, running tasks/processes, and recent files across compaction, directly targeting the "needs to be reminded to continue" failure mode.
- Context grows more slowly between compactions via deterministic `beforeRequest` clearing, and every cleared or truncated output stays recoverable via file path or re-read.
- Head+tail truncation preserves both schemas/headers and trailing errors/summaries for MCP connectors and web fetches without leaking secrets to disk.
- Removing volatile live health and running processes from system prompt sections keeps the prompt prefix stable across runtime state changes.
- Internal tail notes (working-state and budget signals) are explicitly labeled internal context so they are never confused with owner instructions or persisted as owner memory.
