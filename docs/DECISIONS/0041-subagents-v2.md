# ADR-0041: Migrate subagents to Codex Multi-Agent V2 with shared workspace default and durable mailbox

> **Accepted** Replace Wivyn's Codex Multi-Agent V1 subagent surface ([ADR-0040](0040-subagents.md)) directly (zero compatibility layers) with Codex Multi-Agent V2 (`spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`) plus Wivyn's `agent_branch` tool for opt-in `dry_run` staged branches. Subagents use hierarchical path addressing (`/root/<task_name>`) over a tree-ready SQLite ledger and durable mailbox (`subagent_mailbox`), share the host/project working directory by default (`mode: "shared"`) with opt-in LayerFS isolation (`mode: "dry_run"`, failing loudly if unavailable), remove built-in roles in favor of independent plan-mode inheritance, resolve optional user-configured model overrides (`explicit model > subagentDefault > parent model`) without hardcoded model lists, use conditional full history forking (`fork_turns: "all" | "none"`), enforce a tree-scoped concurrency limit of 3 active subagents, coalesce parent wake-ups on completions/failures while keeping plain `send_message` non-waking, and track shared-workspace subagent file edits directly in completion evidence.

## Context

Wivyn adopted Codex Multi-Agent V1 in [ADR-0040](0040-subagents.md) alongside default LayerFS copy-on-write isolation ([ADR-0027](0027-layerfs-parallel-workspaces.md)). Operational experience and alignment with Codex Multi-Agent V2 surfaced five structural gaps:

1. **Workspace friction and platform skew**: isolating every general subagent in LayerFS and running a 3-way merge at turn end prevented sibling agents from seeing each other's changes immediately, prevented the parent from inspecting live progress on disk, complicated multi-turn reuse and future nesting, and created divergent behavior between macOS and Linux.
2. **Rigid V1 lifecycle and addressing**: UUID-only handles, explicit `close_agent`/`resume_agent` slot management (where idle agents held slots), and targeted `wait_agent({ targets })` calls added orchestration overhead and lacked bidirectional messaging (`send_message`), non-destructive interruption (`interrupt_agent`), and tree discovery (`list_agents`).
3. **Unnecessary built-in roles and role model slots**: `default`, `explorer`, and `worker` duplicated responsibilities better expressed in task prompts and Skills, while three separate model slots (`subagentDefault`, `subagentExplorer`, `subagentWorker`) prevented callers from selecting arbitrary user-configured models on demand.
4. **Over-stripped history inheritance**: V1 `fork_context` always discarded tool calls and results even when parent and child shared the same model and compatible provider format, forcing subagents to re-read files the parent had already inspected.
5. **Personal-agent background semantics**: unlike interactive coding-only sessions where a parent only sees completions on the next user turn, a personal agent must wake an idle parent (with coalescing) when background subagents finish or fail while the owner is away, while never waking on plain progress messages or mistaking inter-agent reports for owner speech.

## Superseded Decisions

This ADR formally supersedes:

- **[ADR-0027](0027-layerfs-parallel-workspaces.md)**'s requirement that all project-bound general subagents run in isolated LayerFS workspaces with default 3-way auto-merge on completion. Normal subagents now run in the shared project working directory (`mode: "shared"`), while LayerFS is retained specifically for opt-in staged dry runs (`mode: "dry_run"`) and routines (`code_dry_run`). The prohibition against silently falling back to host writes when isolation is requested remains strictly in force.
- **[ADR-0040](0040-subagents.md)**'s V1 tool surface (`send_input`, `close_agent`, `resume_agent`), built-in roles (`default`, `explorer`, `worker`, `agent_type`), V1 `fork_context`, role-specific model slots (`subagentExplorer`, `subagentWorker`), 6-open-thread slot accounting, and default auto-merge path.

Standing invariants in [ADR-0014](0014-v2-architecture.md) (no approval or permission layers), [ADR-0031](0031-background-task-ledger.md) (durable task ledger), [ADR-0032](0032-feedback-provenance.md) (durable input provenance), [ADR-0033](0033-routines.md) (routines), [ADR-0035](0035-proactivity-and-briefings.md) (proactivity), [ADR-0036](0036-completion-evidence-and-evals.md) (completion evidence), [ADR-0038](0038-context-engineering.md) (no model-visible context-budget pressure), and [ADR-0039](0039-code-mode.md) (direct-model-only subagent tools) remain intact and aligned.

## Architectural Decisions

### 1. Codex Multi-Agent V2 tool surface plus `agent_branch` (no compatibility layer)

Delete `send_input`, `close_agent`, `resume_agent`, `AgentRoleSchema`, `agent_type`, `fork_context`, `subagentExplorer`, and `subagentWorker`. Expose seven direct-model-only tools (`callers: ['model']`, blocked inside `codemode` scripts):

| Tool | Arguments | Return Shape | Semantics |
| --- | --- | --- | --- |
| `spawn_agent` | `{ task_name, message, fork_turns?, model?, reasoning_effort?, mode? }` | `{ task_name, agent_path }` | Spawns a child at `/root/<task_name>` (PR 1 single-level: `/root` only; nesting lands in PR 2). Enforces tree-scoped limit of 3 active (`pending_init` / `running`) subagents. |
| `send_message` | `{ target, message }` | `{ ok: true }` | `QueueOnly`: appends a `MESSAGE` entry to `subagent_mailbox`. Delivers to an actively running recipient (child or `/root`) via durable passive `type: 'write'` entries at safe in-turn tool boundaries (`afterTools` / active tool rounds) without ever using `steer` or starting an independent turn (including during final generation, `yield`, or `afterRun`); if idle, keeps it queued without waking the recipient. |
| `followup_task` | `{ target, message }` | `{ ok: true, agent_path }` | `TriggerTurn`: rejects targeting `/root`, enforces plan-mode read-only safety against writable children, writes `NEW_TASK` to `subagent_mailbox`, and starts a new turn (or steers/queues if busy) while reusing the child's history and model config. |
| `wait_agent` | `{ timeout_ms? }` | `{ message, timed_out }` | Waits until the caller's mailbox has undelivered updates, the caller turn is aborted, or timeout expires (default `30_000 ms`, min `10_000 ms` clamped up with notice, max `3_600_000 ms` error if exceeded). Does not return raw payloads; mailbox messages enter context directly. |
| `interrupt_agent` | `{ target }` | `{ previous_status }` | Rejects `/root` and self. Aborts an active turn, transitions the target to `interrupted` (reusable via `followup_task`), and does **not** emit `FINAL_ANSWER`. |
| `list_agents` | `{ path_prefix? }` | `{ agents: [{ agent_name, agent_path, agent_status, workspace_mode?, staged_branch? }] }` | Lists agents in the caller's conversation tree, optionally filtered by path prefix. |
| `agent_branch` | `{ action: 'apply' \| 'discard', branch }` | Text + `AgentBranchDetails` | Applies or discards a persisted `dry_run` LayerFS staged branch. |

### 2. Shared workspace default and opt-in `dry_run` isolation

- **`mode: "shared"` (default)**: subagents work directly in the parent's project working directory. Parallel conflicts are managed through explicit task/file division and final verification. The default 3-way auto-merge path is removed.
- **`mode: "dry_run"` (opt-in)**: acquires a copy-on-write LayerFS workspace, stages edits on a durable branch in `subagent_staged_branches` without touching the host tree, and exposes explicit apply/discard via `agent_branch`.
- **Fail loudly**: if `mode: "dry_run"` is requested without an attached project or when LayerFS isolation is unavailable, `spawn_agent` fails with an explicit error and never falls back to direct host writes.
- **Routines `code_dry_run`**: routines prompt V2 `spawn_agent({ task_name, message, mode: "dry_run" })` + `wait_agent` and query persisted staged branches from the task ledger rather than reading `wait_agent`'s payload.

### 3. Tree-ready SQLite ledger, durable mailbox, waking, and coalescing

- **Tree-ready schema (`tasks.sqlite`)**: `subagents` stores `tree_id`, stable `id` (`agent_id`), unique-per-tree `agent_path`, `parent_agent_path`, `task_name`, `parent_planning`, `workspace_mode`, `delegated_task`, `delegated_request_id`, `model_id`, `reasoning_effort`, `status`, `turn_count`, and `staged_branch`. Startup migration atomically rebuilds legacy V1 tables and retires existing V1 rows cleanly so startup never crashes.
- **Durable mailbox (`subagent_mailbox`)**: scoped by `tree_id` with `message_id`, `seq`, stable `recipient_agent_id` / `sender_agent_id`, display paths (`recipient_path` / `sender_path`), `kind` (`NEW_TASK` | `MESSAGE` | `FINAL_ANSWER`), `body`, `trigger_turn`, `wake_parent`, `subagent_turn_number`, `origin_request_id`, `provenance_json`, `delivered_at`, `submission_id`, and `created_at`.
- **Durable passive delivery and idempotent batches**: `send_message` (`QueueOnly`) owns message state in `subagent_mailbox`, persists immutable delivery batches (`subagent_mailbox_batches`) before Pi admission for crash-idempotent reconciliation, and delivers into active runs solely through passive `type: 'write'` entries at safe tool-round boundaries (`afterTools` / active tool rounds) so a queued message can never trigger an independent turn during final generation, `yield`, or `afterRun`. `followup_task` (`TriggerTurn`) steers active recipients at safe tool boundaries or atomically reserves an active slot under the tree lock when waking an idle child.
- **Parent waking and coalescing**: plain `send_message` (`wake_parent = 0`) never wakes an idle parent. Child `FINAL_ANSWER` completions and errors (`wake_parent = 1`) wake an idle parent exactly once via `admitInternalReport` when the parent conversation is active/unarchived, coalescing multiple completions arriving together into a single wake-up. User notification policy remains separate in proactivity, routines, and notifications.
- **Plain-text rendering with structured provenance**: inter-agent messages render as provider-agnostic plain text (`Message Type / Task name / Sender / Payload`) while carrying structured internal provenance (`wivyn.task-report` / `backgroundTask`) so memory, proactivity, routines, and completion evidence never treat subagent messages as owner speech.

### 4. Role removal, independent plan-mode inheritance, and delegation policy

- **No built-in roles**: all subagents use an independent `SubagentDoc` identity (`isSubagent: true`, `agentId`, `agentPath`, `treeId`, `parentPlanning`, `delegatedTask`, `delegatedRequestId`).
- **Plan-mode read-only**: enforced independently via `parentPlanning` and live parent plan-mode checks across direct tools, `codemode`, dynamic `addTools`, and `followup_task` (blocking a plan-mode caller from commanding an existing writable subagent). Existing child boundaries (`rootOnly`, `waitsOnOwner`, memory writes blocked except `memory_recall`, and PR 1 single-level `spawn_agent` restriction) remain enforced.
- **Proactive delegation**: root decides autonomously when to delegate independent parallel work or cross-verification, handles simple or conflict-prone work directly, and honors explicit user instructions. Delegation policy is never tied to any specific model, provider, or reasoning tier.

### 5. Provider-agnostic model overrides and conditional full fork

- **Model precedence**: `explicit spawn_agent.model > configured slots.subagentDefault > parent model`. `model` accepts any stable model ID present in the user's configuration; unknown or unavailable explicit models fail loudly without silent substitution. `reasoning_effort` is optional; switching models without explicit `reasoning_effort` adopts the target model's default thinking level. Subsequent `followup_task` turns reuse the child's own model configuration.
- **Conditional full fork (`fork_turns: "all" | "none"`, default `"all"`)**:
  - When parent and child share the same model and compatible provider format, Core forks the parent's current effective history via Pi Durable `forkConversation` at the latest balanced (tool-call-paired) entry, respecting post-compaction context, preserving `SubagentDoc` child identity, and appending an explicit inherited-context note.
  - Across providers or incompatible formats, Core constructs a portable context stripping vendor-specific reasoning blocks, signatures, encrypted/redacted payloads, and unrecognized tool records.
  - `fork_turns: "none"` starts a fresh child conversation with only its delegated task.
- **Delegated task identity**: post-compaction working-state recovery reads persisted `delegatedTask` / `delegatedRequestId` directly rather than scanning for the first `pi.user` entry.

### 6. Shared-workspace completion evidence

- Core records actual file modifications performed by shared-workspace subagents in `subagent_file_changes` (attributed to `agent_id`, `agent_path`, `turn_number`, `origin_request_id`, `file_path`, and parent entry order) and feeds both shared-workspace edits and applied `dry_run` `agent_branch` events into turn completion evidence, invalidating earlier parent verifications whenever later subagent edits occur.

## Consequences

- PR 1 delivers the complete single-level V2 replacement over a tree-ready schema (`maxDepth = 1`; only `/root` may call `spawn_agent`). PR 2 will lift depth restrictions and add cross-level scheduling, cancellation, recovery, and waiting-slot yield without schema migration.
- macOS and Linux now share identical default subagent execution semantics (`mode: "shared"`), while `mode: "dry_run"` continues to rely on native LayerFS helpers where available.
- Existing V1 subagent tests, Swift trace tests, and harness evaluation scenarios are updated to target the V2 tool surface and semantics.
