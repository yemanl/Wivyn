# ADR-0040: Rebuild subagents to match OpenAI Codex Multi-Agent V1 parity with LayerFS isolation and durable SQLite ledger

> **Accepted** (Superseded by [ADR-0041](0041-subagents-v2.md), which also removed plan mode, `isExploreSafe`, built-in roles, and LayerFS isolation) Replace Wivyn's legacy monolithic `task` tool directly (zero compatibility layers) with OpenAI Codex's Multi-Agent V1 tool surface (`spawn_agent`, `send_input`, `wait_agent`, `close_agent`, `resume_agent`) plus Wivyn's `agent_branch` tool for staged LayerFS `dry_run` branches. Subagents run on Pi Durable 1.12.0 conversations tracked in Core's existing `tasks.sqlite` durable ledger with Codex's exact status machine (`pending_init`, `running`, `interrupted`, `completed`, `errored`, `shutdown`, `not_found`), depth limit (`maxDepth = 1`), concurrency limit (`maxThreads = 6` open agents including idle/completed agents until `close_agent`), built-in roles (`default`, `explorer`, `worker`), sanitized `fork_context` history copying, configured subagent slot overrides (`subagentDefault`, `subagentExplorer`, `subagentWorker`), LayerFS isolated workspaces with pre-completion 3-way merge, crash recovery, and exactly-once completion notifications — with zero approval layers, zero context-budget pressure, and zero new dependencies.

## Context

Wivyn's prior monolithic `task` tool conflated synchronous execution, parallel batches, background execution, branch management, and status polling into one overloaded schema (`kind: 'explore' | 'general'`, `tasks[]`, `background`, `action: 'list' | 'get' | 'stop' | 'apply' | 'discard'`). This created three structural limitations compared to OpenAI Codex's Multi-Agent V1 design:

1. **No persistent multi-turn child reuse**: once a subagent finished, the parent could not send follow-up input (`send_input`) to reuse its warm history and workspace, nor interrupt and redirect an in-flight child (`interrupt: true`), nor reopen a closed agent (`resume_agent`).
2. **Split sync vs. async execution model**: background tasks could not be used with project-bound LayerFS workspaces or awaited selectively (`wait_agent`), while synchronous batches blocked the parent turn until every child finished.
3. **No structured role/model specialization**: subagents had no `worker` ownership guidance, no sanitized `fork_context` option to inherit conversational context without raw tool payloads, and no configured per-role model or `reasoning_effort` overrides.

## Architectural Decisions

### 1. Codex Multi-Agent V1 tool surface (no compatibility layer)

Delete `TASK_TOOL`, `TaskArgumentsSchema`, `TaskKindSchema`, and `TaskDetailsSchema` completely and expose six model-only tools (`callers: ['model']`) in `apps/core/src/modules/task/`:

| Tool | Arguments | Return Shape | Semantics |
| --- | --- | --- | --- |
| `spawn_agent` | `{ message, agent_type?, fork_context?, model?, reasoning_effort?, mode? }` | `{ agent_id, nickname }` | Spawns an async child conversation (`default`, `explorer`, or `worker`), enforces `maxDepth = 1` and `maxThreads = 6` open agents, and returns immediately. |
| `send_input` | `{ target, message, interrupt? }` | `{ submission_id }` | Rejects `shutdown` agents (directing caller to `resume_agent`). If `running` and `interrupt: true`, aborts the active turn cleanly through `interrupted` and starts a fresh turn. If `running` and `interrupt: false`, queues behind the active turn. If idle (`completed`, `errored`, `interrupted`), starts a fresh turn preserving history and workspace. |
| `wait_agent` | `{ targets, timeout_ms? }` | `{ status: Record<string, AgentStatus>, timed_out }` | Returns immediately if any target is already in a final status (`completed`, `errored`, `shutdown`, `not_found`). Otherwise waits until ANY target reaches a final status or deadline expires (default `30_000 ms`, clamped to `10_000..3_600_000 ms`). Respects parent turn abort without killing running children. |
| `close_agent` | `{ target }` | `{ previous_status }` | Transitions the agent to `shutdown`, aborts any active turn, kills child processes, releases any open LayerFS mount, and frees its concurrency slot. |
| `resume_agent` | `{ id }` | `{ status }` | Reopens a `shutdown` agent back to its last idle status (subject to `maxDepth = 1` and `maxThreads = 6`), or returns its current status if already open. |
| `agent_branch` | `{ action: 'apply' \| 'discard', branch }` | Text + `AgentBranchDetails` | Applies or discards a LayerFS `dry_run` staged branch (preserving [ADR-0027](0027-layerfs-parallel-workspaces.md)). |

### 2. Status machine, limits, and roles

- **Status machine (`AgentStatusSchema`)**: `pending_init`, `running`, `interrupted` (non-final); `completed` (carries `last_agent_message` plus optional LayerFS `changedFiles`, `mergedFiles`, `conflictFiles`, `stagedBranch`), `errored` (carries `message`), `shutdown`, `not_found` (final). `isFinalAgentStatus(status)` is true iff status is not `pending_init`, `running`, or `interrupted`.
- **Depth limit (`maxDepth = 1`)**: children never receive any of the six subagent tools; attempting to call them from a child returns `"Agent depth limit reached. Solve the task yourself."`.
- **Concurrency limit (`maxThreads = 6`)**: at most 6 non-`shutdown` agents per parent conversation. Matching Codex, `completed`, `errored`, and `interrupted` agents remain open and count toward the 6-agent limit until `close_agent` is called.
- **Built-in roles (`AgentRoleSchema`)**:
  - `explorer`: read-only tools (`isExploreSafe`) plus read-only `codemode`; permitted during plan mode; Codex explorer instructions (fast, authoritative, parallelizable, reusable via `send_input`).
  - `worker`: full working tools plus `codemode`; Codex worker instructions (explicit file/module ownership and parallel-worker awareness).
  - `default`: full working tools plus `codemode`; default autonomous instructions.

### 3. Sanitized `fork_context` preserving M9 delegation recovery

When `spawn_agent` is called with `fork_context: true`:

- Core reads the parent's active context (`parent.context()`) and extracts only user and assistant text messages, stripping `pi.tool-result`, `toolCall` blocks, `thinking`/reasoning blocks, images, `wivyn.feedback` / internal feedback turns, and transient reminder tags (`<wivyn-working-state>`, `<wivyn-context-notice>`, `<wivyn-internal>`).
- The sanitized messages are written into the child conversation as a single `wivyn.forked-context` entry before submitting the child's initial prompt (`pi.user`).
- Because M9's post-compaction working-state builder (`resolveChildFirstUser` in `apps/core/src/modules/context/index.ts`) scans for the first `pi.user` entry, the child's own delegation prompt is always preserved across compaction rather than shadowed by forked parent messages.

### 4. Intentional deviations from OpenAI Codex

| Area | OpenAI Codex | Wivyn M11 | Rationale |
| --- | --- | --- | --- |
| Workspace isolation & `dry_run` | Shared cwd / OS sandbox | LayerFS isolated workspaces + 3-way merge BEFORE transitioning to `completed`, plus `mode: 'apply' \| 'dry_run'` and `agent_branch` | Preserves [ADR-0027](0027-layerfs-parallel-workspaces.md) parallel write isolation and staged branch review. |
| Durability & notifications | In-memory thread manager + rollout files | Pi Durable conversations + `tasks.sqlite` durable ledger (`subagents` + `subagent_reports`) + pre-resume crash cleanup + exactly-once completion notifications (`admitInternalReport`) | Preserves [ADR-0031](0031-background-task-ledger.md) and [ADR-0032](0032-feedback-provenance.md) crash safety and typed `backgroundTask` provenance. |
| Model & thinking overrides | Free-form preset names + service tier | Only subagentDefault, subagentExplorer and subagentWorker slots resolving to any available model in the user's model configuration. Thinking uses models.thinkingFor. | Reject direct model IDs and unsupported slot identities. An omitted slot can inherit the parent. |
| Input modality | `message` or multimodal `items[]` | Text `message` string | Matches Wivyn protocol and Pi Durable text tool submissions. |
| Approvals / permissions | Guardian / approval policy | None | Standing invariant ([ADR-0014](0014-v2-architecture.md)): Wivyn acts with owner authority without approval flows. |
| Context-budget pressure | Context/cost hints | None (model-invisible) | Standing amendment ([ADR-0038](0038-context-engineering.md)): never expose context-budget pressure to the model. |

## Verification

- **Protocol & Swift codegen**: `pnpm swift` regenerates `apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift`; `apps/macos/WivynKit/Tests/WivynKitTests/TraceTests.swift` covers all six subagent tools (`spawn_agent`, `send_input`, `wait_agent`, `close_agent`, `resume_agent`, `agent_branch`) in native trace rendering.
- **Deterministic unit & fault-injection suites (`apps/core/src/modules/task/*.test.ts`, `changes.test.ts`, `evidence.test.ts`)**:
  - Tool tests cover the lifecycle, depth and concurrency limits, planning, slot selection, timeout clamping and wait results. The override tests accept any available configured model and reject direct model IDs, unknown slots, and unconfigured or unavailable slot models.
  - Storage tests reopen SQLite at promotion and before activation with simulated Pi acceptance. They inject failed launch, abort and cleanup operations. The redirect integration test seeds a pending redirect after stopping Core and counts original and replacement model calls on restart.
  - Migration tests exercise typed and untyped admissions, inherited copies and an outstanding acknowledgement. Other tests cover checkpoint errors, late edits, conflicts, file modes, symlinks, branch claims and staged apply recovery. These fixtures simulate durable boundaries without killing a live LayerFS daemon.
- **Native LayerFS integration tests** (`apps/core/src/modules/task/overrides.test.ts`, `apps/core/src/modules/codemode/codemode.test.ts`): real end-to-end LayerFS mount, parallel merge, `dry_run` staging, and unmount tests; automatically gated on local `layerfs`/`layerfs-daemon` binary availability (`pnpm layerfs:build`).
- **Offline deterministic harness evals** (`apps/core/src/testing/harness/scenarios/personal-agent-subagents.ts`): two deterministic M11 personal-agent scenarios via `pnpm eval:harness` covering the end-to-end subagent lifecycle, follow-ups, interruption, depth/slot limits, and `fork_context`.
