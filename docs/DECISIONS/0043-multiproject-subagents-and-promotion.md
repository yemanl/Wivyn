# ADR-0043: Bind subagents to projects and promote existing conversations

> **Accepted** One owner conversation can coordinate several projects and expose a background agent as a visible project conversation without copying its history.

## Context

[ADR-0041](0041-subagents-v2.md) places every child in its parent's directory. This couples
unrelated projects when one conversation coordinates work across repositories. Copying a useful
agent into a fresh conversation would split its transcript, mailbox and pending work.

## Decision

Keep two levels. The owner delegates with `spawn_agent`. Its optional `working_dir` must name an
existing absolute directory. Core resolves symlinks before reserving a task. Omission inherits
the parent's project. The canonical directory travels with the task in `tasks.sqlite`, the Pi
agent and the registry. Project instructions and LSP root discovery use that directory.

Keep per-agent file and shell events. Changes in a different project belong to the child's turn.
Parent completion evidence uses the project captured at admission, including when historical
requests are read after the parent switches projects. [ADR-0042](0042-observational-verification.md)
continues to govern verification.

`task.promote({ conversationId })` sets the task's durable `promoted` flag. The conversation list then
includes the existing child. `task.projects({ ownerConversationId })` lists child IDs, paths, directories and promotion status. Selection, history, working directory and mailbox
retain the same identifiers across restart. Direct text submissions use the task delivery path
and the owner's request ID for retries. The original parent still receives completion reports.
Promotion keeps the child tool boundaries and concurrency accounting.

## Consequences

A directory scopes relative tools, project rules and evidence. It provides no filesystem sandbox.
Same-project agents share files by default. Optional per-task Git worktrees are deferred to #183.
A promoted conversation keeps its project binding. The initial protocol supports text submissions
there and rejects attachments and explicit queue modes. Client presentation is separate work.
