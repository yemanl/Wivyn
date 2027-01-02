# ADR-0039: Add durable code mode with full wrapper enforcement across plan mode, subagents, hooks, evidence, redaction, and context spill

> **Accepted** Add durable code mode to Wivyn as a built-in core module (`codemode`) powered by Pi Durable 1.12.0 (`@earendil-works/pi-durable/codemode`) and `@earendil-works/pi-codemode@1.12.0` (`CodemodeSandbox` QuickJS/WASM VM in a worker thread, promoted from transitive to direct dependency of `apps/core`). Models may write short JavaScript scripts via the `codemode` tool that invoke Wivyn's conversation tools as `await tools.<name>(args)` while keeping intermediate tool outputs out of the LLM context. Every nested call executes through Pi Durable's `ToolTask` and Wivyn's existing wrappers (plan-mode read-only enforcement, subagent role filtering and LayerFS path remapping, `PreToolUse`/`PostToolUse` hooks, file-change tracking, M7 completion evidence counted once including across restart replay, M8 connector redaction, and M9 redact-then-spill truncation and old-result clearing) — with zero approval layers, zero new SQLite databases, and no compatibility layers.
>
> **Note (ADR-0041)**: Plan-mode enforcement, `allowInPlan`, `plan_ready`, built-in subagent roles, and LayerFS path remapping referenced below were removed under [ADR-0041](0041-subagents-v2.md); nested `codemode` calls still enforce ordinary child tool boundaries, hooks, file-change tracking, completion evidence, redaction, and spill truncation.

## Context

Wivyn's personal-agent harness now has reliable settlement, background tasks, routines, typed memory, proactivity, completion evidence, connectors, and context engineering (M1–M9). However, multi-step tool workflows still round-trip every intermediate tool result through the LLM:

1. **Context bloat on fan-out work**: reading 15 files, filtering a large connector response, or chaining `connector_discover` → `connector_call` → local inspection currently costs N model turns and dumps every intermediate payload into the conversation transcript.
2. **`bash` cannot call Wivyn tools**: shell scripts can process local files, but cannot call `connector_call`, `memory_recall`, `web_fetch`, `lsp`, or `session_search`, nor inherit Wivyn's durable replay or LayerFS subagent remapping.
3. **Runtime already ships durable code mode**: `@earendil-works/pi-durable@1.12.0` already exports `@earendil-works/pi-durable/codemode` (`createCodemodeExtension`, `createCodemodeTool`) backed by `@earendil-works/pi-codemode@1.12.0` (QuickJS/WASM in a worker thread, deterministic replay journal, `store`/`load`, `api()` discovery, `details.calls`).

## Architectural Decisions

### 1. Fixed built-in module and direct dependency

- Promote `@earendil-works/pi-codemode` pinned at `1.12.0` (same vendor and exact version as `@earendil-works/pi-durable@1.12.0`) to a direct dependency of `apps/core`. Add no other dependencies.
- Register a built-in `codemode` module (`apps/core/src/modules/codemode/index.ts`) in `BUILT_IN_MODULE_NAMES` and `builtInModules()` (fixed module table, ADR-0014; no plugin manager).
- Construct one shared `CodemodeSandbox` instance per core runtime (closed cleanly in `stop()`) and wire `createCodemodeExtension({ sandbox, models: false, ... })` into the module's tools, tasks (`CodemodeDeadlineTask`), hooks (`scriptOnlyHint`), and prompt section.
- Set `models: false`: scripts call Wivyn's own registered tools rather than hidden Pi model-catalog / image-generation globals that Wivyn does not configure.

### 2. Tool surface: which tools scripts may call

- **Direct tools remain direct**: existing Wivyn tools are NOT converted to script-only. Single-call turns (`read`, `edit`, `bash`, `connector_call`, etc.) stay direct without breaking existing workflows, tests, or evals.
- **Model-only tools (`callers: ['model']`)**:
  - `codemode` itself (already `callers: ['model']` in Pi Durable — prevents recursive VM nesting).
  - Owner-prompt tools (`ask`, `waitsOnOwner: true`) — scripts cannot block a QuickJS VM on human-in-the-loop prompts.
  - Turn-terminating control tools (`plan_ready`, `routine_report_silent`, `exploration_defer`) — Pi Durable deliberately discards nested `control` objects (`control.terminate`), so turn-terminating proposals and settlement signals must remain direct model calls.
  - Subagent orchestration tool (`task`) — `task` already supports parallel batches (`tasks: [...]`), background ledger tracking, and LayerFS merge/conflict reporting directly; keeping `task` model-only keeps subagent boundaries transparent and prevents nested orchestration confusion.
- **Callable from scripts**: all other conversation tools in `agent.callable` — including `read`, `write`, `edit`, `bash`, `find`, `grep`, `lsp`, `connector_status`, `connector_discover`, `connector_call`, `memory_recall`, `session_search`, `web_search`, `web_fetch`, `todo`, `process_*`, etc. (subject to the active conversation's role and mode filters below).

### 3. Wrapper guarantees (zero bypasses)

Every nested call made by `await tools.<name>(args)` executes through Pi Durable's `ToolTask`, which resolves the tool from `agent.callable`, runs `beforeTool` hooks, invokes the wrapped tool's `execute`, and runs `afterTool` hooks. Wivyn enforces every invariant on nested calls identically to direct calls:

1. **Plan-mode read-only enforcement (`plan/index.ts`)**:
   - `codemode` sets `allowInPlan: () => true` so the model can run read-only analysis scripts while planning.
   - Every nested call hits `plan/index.ts`'s `all` wrap and `ToolTask` `beforeTool` hook; any non-read-only nested call (`write`, `edit`, `bash`, mutating connector/process/memory tools) is blocked with the standard plan-mode error.
2. **Subagent role filtering and LayerFS remapping (`task/index.ts`)**:
   - `isPermittedForSubagent` permits `codemode` for both `general` and `explore` subagents (and when `parentPlanning` is true).
   - Every nested call inside a subagent's `codemode` script hits `task/index.ts`'s `all` wrap AND a `ToolTask` `beforeTool` hook enforcing `isPermittedForSubagent`. Thus `explore` children (and children of planning parents) can run read-only scripts but cannot execute `write`, `edit`, `bash`, `task`, `rootOnly`, or non-`memory_recall` memory tools; `general` children with a LayerFS workspace have nested file tool arguments remapped through `remapSubagentToolArgs`.
3. **Hooks `PreToolUse` / `PostToolUse` (`hooks/index.ts`)**:
   - `hooks` wraps all tools via `wraps: [{ all: true }]`. Nested calls inside `codemode` invoke the wrapped tools, firing `PreToolUse` (including block/deny decisions) and `PostToolUse` for each nested call as well as for `codemode` itself.
4. **File-change tracking (`changes/index.ts`)**:
   - `changes` wraps `effect: 'files'` tools (`write`, `edit`, `bash`). Nested calls hit those wrappers, recording file diffs and change history normally.
5. **M7 completion evidence (`conversations/evidence.ts`) — counted once, including replay**:
   - Nested calls do not emit top-level `pi.tool-result` transcript entries, and Pi's `details.calls` truncates `args` for display and omits `exitCode`/`outputText`.
   - The `codemode` module records structured nested-call evidence via a `ToolTask` `afterTool` hook for calls with `call.parent !== undefined`, keyed deterministically by nested call ID (`<parentCallId>/c<id>`) in a task-scoped or durable map attached to the settled `codemode` result's `details.nestedEvidence` (capped and redacted).
   - `conversations/evidence.ts` ingests `details.nestedEvidence` when scanning `codemode` `pi.tool-result` entries, updating `filesEdited`, `verifications`, `sourcesRead`, `lastEditEntryId`, `lastPassingVerificationEntryId`, `staleVerification`, and `hasUnknownShellEffects` using the exact same rules as direct calls.
   - Deduplication by `nestedCallId` guarantees that a restart/replay of a `codemode` script counts each nested edit or verification **exactly once** (never double-counted, never lost on replay).
6. **M8 connector redaction (`mcp/call.ts` + `codemode`)**:
   - `connector_call` performs single-pass secret redaction inside its own `execute` before returning, so scripts calling `tools.connector_call` never receive raw connector secrets.
   - In addition, `codemode`'s own aggregated text output runs through Wivyn's redaction pass (active connector secrets + Tier A secret patterns) before returning to the model or writing any spill file to disk.
7. **M9 spill truncation, context clearing, and working-state recovery (`runtime/tool-output.ts`, `context/clearing.ts`, `context/working-state.ts`)**:
   - `codemode` output exceeding Wivyn's inline output limit is redacted first and then truncated via the shared `spillAndTruncate` helper (head+tail, `0o600` file under the conversation's `tool-output` directory, trusted `details.spillPath`). Any Pi-managed temp `fullOutputPath` is cleaned up / not left unredacted on disk.
   - `'codemode'` is added to `CLEARABLE_TOOL_NAMES` in `context/clearing.ts`, using trusted `details.spillPath` (validated against `allowedSpillDirs`) for restorable clearing pointers.
   - `context/working-state.ts` extracts files read/written by nested `read`/`write`/`edit` calls recorded in `codemode` `details.nestedEvidence` / `details.calls` so post-compaction working-state recovery retains files touched inside scripts.

### 4. Prompt guidance

- Append concise guidance in the `codemode` prompt section explaining when to prefer a script (looping over many files, filtering or aggregating large tool/connector outputs before returning a summary, chaining 3+ dependent calls without intermediate LLM round-trips) vs. a direct tool call (1–2 simple calls, or when direct streaming/diff presentation is preferable).
- **No context-budget pressure**: per the 2026-12-29 amendment to [ADR-0038](0038-context-engineering.md) (PR #161), the guidance never mentions remaining context budget or urges the model to rush or wrap up.

### 5. Durability, sandbox limits, and error surfacing

- **Durability**: Pi Durable's `CodemodeRunDoc` and `CodemodeJournalDoc` journal VM start data, seed, clock, and delivered nested-call results; `CodemodeDeadlineTask` handles timed parking. On restart, `codemode` replays deterministically from the journal and reattaches to already-admitted nested calls by key without re-executing finished calls.
- **Sandbox limits**: `CodemodeSandbox` runs each script in an isolated QuickJS/WASM worker thread with no timers, `fetch`, `process`, `require`, or filesystem access. Default wall timeout `60_000 ms` (overridable by script `// @options: { "timeout_ms": ... }` up to a bounded ceiling of `300_000 ms`), bounded memory (`64 MiB` QuickJS heap limit where supported by `CodemodeSandboxOptions`), and bounded inline output via `spillAndTruncate`.
- **Error surfacing**: script parse/runtime errors, timeouts, aborts, and sandbox failures return `isError: true` with the error kind, message, partial output produced before failure, and the list of nested calls made prior to failure (explicitly noting they were not undone).

### 6. Protocol and macOS impact

- `packages/protocol/src/modules/conversations/transcript.ts` already types tool result `details` as `z.json().nullable()`. No breaking protocol schema change is required unless observability adds new fields; if `packages/protocol/` is modified, `pnpm swift` and `apps/macos/` callers are updated in the same change.

## Verification & Evaluation Plan

- **Unit & integration tests** (`apps/core/src/modules/codemode/codemode.test.ts`):
  - Basic script execution, `text()`, return value, `store()`/`load()`, `ALL_TOOLS` / `api()`, error surfacing, timeout enforcement.
  - Plan mode blocks nested `write`/`edit`/`bash` while allowing nested `read`/`grep`.
  - `explore` subagent can run read-only `codemode` scripts and is blocked from nested writes/edits/bash; `general` subagent can run `codemode` with LayerFS path remapping; `task` and `ask` are unreachable from scripts.
  - `PreToolUse` and `PostToolUse` hooks fire for nested calls (including hook blocking a nested call).
  - A nested check followed by an edit leaves stale verification evidence. The first answer stands
    under [ADR-0042](0042-observational-verification.md), and the check and edit each appear once after reopen.
  - M8 connector redaction: nested `connector_call` receives redacted output inside the script, and `codemode` output/spill files never leak secrets to disk.
  - M9 spill & clearing: large `codemode` output spills post-redaction to `details.spillPath` (`0o600`) and old `codemode` tool results are cleared with restorable pointers.
- **Offline deterministic evals** (`pnpm eval:harness`):
  - Add deterministic M10 personal-agent harness scenarios verifying multi-call script aggregation, wrapper enforcement (plan mode + redaction + spill), and M7 completion evidence on nested edit + verification.
  - Regenerate clean-tree baseline snapshot as `evals/harness/m10-baseline.{json,md}`.
