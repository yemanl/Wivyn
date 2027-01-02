# ADR-0041: Migrate subagents to Codex Multi-Agent V2 with shared workspace and durable mailbox

> **Accepted** Replace Wivyn's Codex Multi-Agent V1 subagent surface ([ADR-0040](0040-subagents.md)) directly (zero compatibility layers) with Codex Multi-Agent V2 (`spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`) and remove LayerFS workspace isolation, `dry_run`, `agent_branch`, `code_dry_run` routines, and plan mode (`plan` module, `plan_ready`, `allowInPlan`, `mutatesState`, `isExploreSafe`, and macOS plan UI) completely. Subagents use hierarchical path addressing (`/root/<task_name>`) over a tree-ready SQLite ledger and durable mailbox (`subagent_mailbox`), run directly in the shared host/project working directory, remove built-in roles while retaining ordinary child tool boundaries, resolve optional user-configured model overrides (`explicit model > subagentDefault > parent model`) without hardcoded model lists, use conditional full history forking (`fork_turns: "all" | "none"`), enforce a tree-scoped concurrency limit of 3 active subagents, coalesce parent wake-ups on completions/failures while keeping plain `send_message` non-waking, and track shared-workspace subagent file edits directly in completion evidence.

## Context

Wivyn adopted Codex Multi-Agent V1 in [ADR-0040](0040-subagents.md) alongside LayerFS copy-on-write isolation ([ADR-0027](0027-layerfs-parallel-workspaces.md)). Operational experience and alignment with Codex Multi-Agent V2 surfaced five structural gaps:

1. **Workspace friction and platform skew**: isolating subagents in LayerFS and running a 3-way merge or staging branches prevented sibling agents from seeing each other's changes immediately, prevented the parent from inspecting live progress on disk, complicated multi-turn reuse and packaging, and created divergent behavior between macOS and Linux.
2. **Rigid V1 lifecycle and addressing**: UUID-only handles, explicit `close_agent`/`resume_agent` slot management (where idle agents held slots), and targeted `wait_agent({ targets })` calls added orchestration overhead and lacked bidirectional messaging (`send_message`), non-destructive interruption (`interrupt_agent`), and tree discovery (`list_agents`).
3. **Unnecessary built-in roles and role model slots**: `default`, `explorer`, and `worker` duplicated responsibilities better expressed in task prompts and Skills, while three separate model slots (`subagentDefault`, `subagentExplorer`, `subagentWorker`) prevented callers from selecting arbitrary user-configured models on demand.
4. **Over-stripped history inheritance**: V1 `fork_context` always discarded tool calls and results even when parent and child shared the same model and compatible provider format, forcing subagents to re-read files the parent had already inspected.
5. **Personal-agent background semantics**: unlike interactive coding-only sessions where a parent only sees completions on the next user turn, a personal agent must wake an idle parent (with coalescing) when background subagents finish or fail while the owner is away, while never waking on plain progress messages or mistaking inter-agent reports for owner speech.

## Superseded Decisions

This ADR formally supersedes:

- **[ADR-0027](0027-layerfs-parallel-workspaces.md)** in full: LayerFS isolated workspaces, 3-way merge reconciliation, `dry_run` staging, `agent_branch`, native LayerFS helper builds/packaging, and `code_dry_run` routines are removed completely. All subagents run directly in the shared project working directory.
- **[ADR-0040](0040-subagents.md)**'s V1 tool surface (`send_input`, `close_agent`, `resume_agent`, `agent_branch`), built-in roles (`default`, `explorer`, `worker`, `agent_type`), V1 `fork_context`, role-specific model slots (`subagentExplorer`, `subagentWorker`), 6-open-thread slot accounting, and LayerFS merge/staging paths.
- **[ADR-0033](0033-routines.md)**'s `code_dry_run` automation mode and `stagedBranch` run metadata; routines retain `script_only` and `agent` modes, and startup migration retires persisted `code_dry_run` definitions and runs cleanly before scheduler startup so retired runs never execute against the real project.
- **Plan mode across Core, protocol, and macOS** (affecting sections of [ADR-0031](0031-background-task-ledger.md), [ADR-0033](0033-routines.md), [ADR-0035](0035-proactivity-and-briefings.md), [ADR-0037](0037-connectors-and-dynamic-tools.md), [ADR-0038](0038-context-engineering.md), [ADR-0039](0039-code-mode.md), and [ADR-0040](0040-subagents.md)): the `plan` module, `plan_ready` tool and notice kind, `allowInPlan`, `mutatesState`, `isExploreSafe`, `parent_planning`, and macOS plan toggle/card UI are removed completely while preserving the durable `todo` list, schedule planning, `effect` metadata, MCP `isReadOnlyTool` safe retry classification, and ordinary child tool boundaries. Startup recovery and historical fork initialization idempotently clear retired `wivyn.plan` documents and restore hidden tools in `AgentDoc.modelTools`.

Standing invariants in [ADR-0014](0014-v2-architecture.md) (no approval or permission layers), [ADR-0031](0031-background-task-ledger.md) (durable task ledger), [ADR-0032](0032-feedback-provenance.md) (durable input provenance), [ADR-0033](0033-routines.md) (routines), [ADR-0035](0035-proactivity-and-briefings.md) (proactivity), [ADR-0036](0036-completion-evidence-and-evals.md) (completion evidence), [ADR-0038](0038-context-engineering.md) (no model-visible context-budget pressure), and [ADR-0039](0039-code-mode.md) (direct-model-only subagent tools) remain intact and aligned.

## Architectural Decisions

### 1. Codex Multi-Agent V2 tool surface (no compatibility layer)

Delete `send_input`, `close_agent`, `resume_agent`, `agent_branch`, `AgentRoleSchema`, `AgentWorkspaceModeSchema`, `agent_type`, `fork_context`, `subagentExplorer`, and `subagentWorker`. Expose six direct-model-only tools (`callers: ['model']`, blocked inside `codemode` scripts):

| Tool | Arguments | Return Shape | Semantics |
| --- | --- | --- | --- |
| `spawn_agent` | `{ task_name, message, fork_turns?, model?, reasoning_effort? }` | `{ task_name, agent_path }` | Spawns a child at `/root/<task_name>` (PR 1 single-level: `/root` only; nesting lands in PR 2). Enforces tree-scoped limit of 3 active (`pending_init` / `running`) subagents and rejects obsolete arguments such as `mode` at the tool boundary. |
| `send_message` | `{ target, message }` | `{ ok: true }` | `QueueOnly`: appends a `MESSAGE` entry to `subagent_mailbox`. Delivers to an actively running recipient (child or `/root`) via durable passive `type: 'write'` entries at safe in-turn tool boundaries (`afterTools` / active tool rounds) without ever using `steer` or starting an independent turn (including during final generation, `yield`, or `afterRun`); if idle, keeps it queued without waking the recipient. |
| `followup_task` | `{ target, message }` | `{ ok: true, agent_path }` | `TriggerTurn`: rejects targeting `/root`, writes `NEW_TASK` to `subagent_mailbox`, and starts a new turn (or steers/queues if busy) while reusing the child's history and model config. |
| `wait_agent` | `{ timeout_ms? }` | `{ message, timed_out }` | Waits until the caller's mailbox has undelivered updates, the caller turn is aborted, or timeout expires (default `30_000 ms`, min `10_000 ms` clamped up with notice, max `3_600_000 ms` error if exceeded). Does not return raw payloads; mailbox messages enter context directly. |
| `interrupt_agent` | `{ target }` | `{ previous_status }` | Rejects `/root` and self. Aborts an active turn, transitions the target to `interrupted` (reusable via `followup_task`), and does **not** emit `FINAL_ANSWER`. |
| `list_agents` | `{ path_prefix? }` | `{ agents: [{ agent_name, agent_path, agent_status }] }` | Lists agents in the caller's conversation tree, optionally filtered by path prefix. |

### 2. Shared workspace only

- All subagents work directly in the parent's project working directory. Parallel write coordination is handled through explicit task/file ownership and final verification.
- Obsolete `spawn_agent` arguments such as `mode` are rejected at the tool boundary so a stale isolation request never silently becomes a shared edit.
- Persisted isolated/dry-run tasks in `tasks.sqlite` are retired to `shutdown` (`retired = 1`) during startup migration without relabeling them shared or replaying pending host applications, and persisted `code_dry_run` routines and runs are dropped and settled during pre-resume cleanup before scheduler startup.

### 3. Tree-ready SQLite ledger, durable mailbox, waking, and coalescing

- **Tree-ready schema (`tasks.sqlite`)**: `subagents` stores `tree_id`, stable `id` (`agent_id`), unique-per-tree `agent_path`, `parent_agent_path`, `task_name`, `delegated_task`, `delegated_request_id`, `model_id`, `reasoning_effort`, `status`, `turn_count`, and durable interrupt/cleanup flags. Startup migration atomically rebuilds legacy/V1/dry-run tables, drops obsolete columns such as `parent_planning`, retires isolated and V1 rows safely, rebuilds mixed pending mailbox batches from surviving messages without duplicating admitted deliveries, and drops obsolete staging/merge tables.
- **Durable mailbox (`subagent_mailbox`)**: scoped by `tree_id` with `message_id`, `seq`, stable `recipient_agent_id` / `sender_agent_id`, display paths (`recipient_path` / `sender_path`), `kind` (`NEW_TASK` | `MESSAGE` | `FINAL_ANSWER`), `body`, `trigger_turn`, `wake_parent`, `subagent_turn_number`, `origin_request_id`, `provenance_json`, `delivered_at`, `submission_id`, and `created_at`.
- **Durable passive delivery and idempotent batches**: `send_message` (`QueueOnly`) owns message state in `subagent_mailbox`, persists immutable delivery batches (`subagent_mailbox_batches`) before Pi admission for crash-idempotent reconciliation, and delivers into active runs solely through passive `type: 'write'` entries at safe tool-round boundaries (`afterTools` / active tool rounds) so a queued message can never trigger an independent turn during final generation, `yield`, or `afterRun`. `followup_task` (`TriggerTurn`) steers active recipients at safe tool boundaries or atomically reserves an active slot under the tree lock when waking an idle child.
- **Parent waking and coalescing**: plain `send_message` (`wake_parent = 0`) never wakes an idle parent. Child `FINAL_ANSWER` completions and errors (`wake_parent = 1`) wake an idle parent exactly once via `admitInternalReport` when the parent conversation is active/unarchived, coalescing multiple completions arriving together into a single wake-up. User notification policy remains separate in proactivity, routines, and notifications.
- **Plain-text rendering with structured provenance**: inter-agent messages render as provider-agnostic plain text (`Message Type / Task name / Sender / Payload`) while carrying structured internal provenance (`wivyn.task-report` / `backgroundTask`) so memory, proactivity, routines, and completion evidence never treat subagent messages as owner speech.

### 4. Role and plan-mode removal, child boundaries, and delegation policy

- **No built-in roles**: all subagents use an independent `SubagentDoc` identity (`isSubagent: true`, `agentId`, `agentPath`, `treeId`, `delegatedTask`, `delegatedRequestId`).
- **Plan mode removed, child boundaries preserved**: the `plan` module, `plan_ready`, `allowInPlan`, `mutatesState`, `isExploreSafe`, and macOS plan UI are deleted. Persisted mid-planning conversations (active, archived, hidden, child, pulse, and historical forks) have hidden tools restored atomically from `wivyn.plan` on startup and fork initialization while keeping todos and transcripts intact. Existing child boundaries (`rootOnly`, `waitsOnOwner`, memory writes blocked except `memory_recall`, and PR 1 single-level `spawn_agent`/`followup_task`/`interrupt_agent` restriction) remain enforced across direct tools, `codemode`, and dynamic `addTools`.
- **Proactive delegation**: root decides autonomously when to delegate independent parallel work or cross-verification, handles simple or conflict-prone work directly, and honors explicit user instructions. Delegation policy is never tied to any specific model, provider, or reasoning tier.

### 5. Provider-agnostic model overrides and conditional full fork

- **Model precedence**: `explicit spawn_agent.model > configured slots.subagentDefault > parent model`. `model` accepts any stable model ID present in the user's configuration; unknown or unavailable explicit models fail loudly without silent substitution. `reasoning_effort` is optional; switching models without explicit `reasoning_effort` adopts the target model's default thinking level. Subsequent `followup_task` turns reuse the child's own model configuration.
- **Conditional full fork (`fork_turns: "all" | "none"`, default `"all"`)**:
  - When parent and child share the same model and compatible provider format, Core forks the parent's current effective history via Pi Durable `forkConversation` at the latest balanced (tool-call-paired) entry, respecting post-compaction context, preserving `SubagentDoc` child identity, and appending an explicit inherited-context note.
  - Across providers or incompatible formats, Core constructs a portable context stripping vendor-specific reasoning blocks, signatures, encrypted/redacted payloads, and unrecognized tool records.
  - `fork_turns: "none"` starts a fresh child conversation with only its delegated task.
- **Delegated task identity**: post-compaction working-state recovery reads persisted `delegatedTask` / `delegatedRequestId` directly rather than scanning for the first `pi.user` entry.

### 6. Shared-workspace completion evidence

Because child work immediately affects the shared project, cancelling a pending parent turn or
archiving its conversation interrupts all active agents in that tree through the durable interrupt
path. Interrupted children remain reusable. Core ends each child's background processes before
reporting completion or starting its next turn. Parent processes retain their own lifetime.

- Core records actual file modifications and shell/process observations performed by shared-workspace subagents in `subagent_file_changes` (attributed to `agent_id`, `agent_path`, `turn_number`, `origin_request_id`, `file_path`, and parent entry order, including joined-submission attribution for busy follow-ups) and feeds them directly into turn completion evidence, invalidating earlier parent verifications whenever later subagent edits or shell effects occur.

## Consequences

- PR 1 delivers the complete single-level V2 replacement over a tree-ready schema (`maxDepth = 1`; only `/root` may call `spawn_agent`). PR 2 will lift depth restrictions and add cross-level scheduling, cancellation, recovery, and waiting-slot yield without schema migration.
- macOS and Linux share identical subagent execution semantics with zero native LayerFS helper build or packaging requirements.
- Existing V1/dry-run subagent tests, Swift trace tests, and harness evaluation scenarios are updated to target the six-tool shared-workspace V2 surface.
