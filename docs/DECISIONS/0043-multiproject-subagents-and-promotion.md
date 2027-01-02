# ADR-0043: Bind subagents to projects, on-demand worktree isolation, and promote existing conversations

> **Accepted** One owner conversation can coordinate several projects, opt into per-task Git worktree + macOS APFS CoW isolation within the same repository, and expose a background agent as a visible project conversation without copying its history.

## Context

[ADR-0041](0041-subagents-v2.md) places every child in its parent's directory. This couples
unrelated projects when one conversation coordinates work across repositories, and leaves
same-project parallel edits sharing one working tree. Copying a useful agent into a fresh
conversation would split its transcript, mailbox and pending work.

## Decision

Keep two levels. The owner delegates with `spawn_agent`. Its optional `working_dir` must name an
existing absolute directory. Core resolves symlinks before reserving a task. Omission inherits
the parent's project. The canonical directory travels with the task in `tasks.sqlite`, the Pi
agent and the registry. Project instructions and LSP root discovery use that directory.

Add optional `spawn_agent.isolation` (`"shared" | "worktree"`, default `"shared"`). `"shared"`
keeps the shared-workspace behavior of [ADR-0041](0041-subagents-v2.md). `"worktree"` validates
that the target directory lies inside a Git repository with at least one commit (`HEAD`) before
reserving a task — non-Git or unborn directories fail loudly and never degrade silently to
`"shared"`. Core creates a detached `git worktree` under `<dataDir>/modules/task/worktrees/<agentId>`
(serialized per source repository) and binds the child's working directory to that worktree (or its
matching relative subdirectory). On macOS APFS, Core clones whitelisted build/dependency caches
(`node_modules`, `.build`, `target`) via `cp -cR` when absent in the checkout; on non-macOS or
when CoW is unsupported (e.g., cross-device `EXDEV`), cloning degrades safely without failing
worktree creation.

Persist `isolation`, `source_repo_dir`, `worktree_path`, `worktree_base_head`, `worktree_status`
(`"active" | "retained" | "cleaned"`), and cloned cache paths in `tasks.sqlite` and surface the
isolation fields in `task.projects`. On turn completion, interruption, shutdown, archive, and
startup recovery, Core inspects the worktree before cleanup: if any uncommitted/untracked changes
(outside untouched cloned caches), new commits (`HEAD != base_head`), checked-out branch, or Git
inspection error exist, Core preserves the directory (`worktree_status = "retained"`) and reports
the retained path explicitly in the `FINAL_ANSWER` report — never silently discarding code. Only
provably clean worktrees are removed with `git worktree remove` + `git worktree prune`
(`worktree_status = "cleaned"`). On startup, Core also sweeps untracked orphan directories under
`worktrees/`, removing only provably clean worktrees whose commits are reachable from the source
repository (or empty directories) and preserving anything dirty or unverified. Reusing a cleaned
worktree agent via `followup_task` recreates its worktree from `source_repo_dir`.

Keep per-agent file and shell events. Changes in a different project or isolated worktree belong
to the child's turn and do not invalidate parent verification of the main repository. Parent
completion evidence uses the project captured at admission, including when historical requests are
read after the parent switches projects. [ADR-0042](0042-observational-verification.md) continues
to govern verification.

`task.promote({ conversationId })` sets the task's durable `promoted` flag. The conversation list then
includes the existing child. `task.projects({ ownerConversationId })` lists child IDs, paths,
directories, isolation/worktree metadata, and promotion status. Selection, history, working
directory and mailbox retain the same identifiers across restart. Direct text submissions use the
task delivery path and the owner's request ID for retries. The original parent still receives
completion reports. Promotion keeps the child tool boundaries and concurrency accounting, and
preserves an isolated worktree until the conversation is archived or shut down.

## Consequences

A directory scopes relative tools, project rules and evidence. It provides no filesystem sandbox.
Same-project agents share files by default and can opt into `isolation: "worktree"` for
conflict-free parallel edits, builds and tests without resurrecting LayerFS or merge helpers.
Detached worktrees start from committed `HEAD` (not uncommitted parent changes), and merging or
discarding retained dirty worktrees remains an explicit action. A promoted conversation keeps its
project binding. The initial protocol supports text submissions there and rejects attachments and
explicit queue modes. Client presentation is separate work.
