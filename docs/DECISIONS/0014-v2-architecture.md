# ADR-0014: v2 architecture — Pi Durable kernel, a real computer, everything else a plugin

> **Amended** by [ADR-0019](0019-native-core.md) (proposed, 2026-11-09): "everything else a plugin" no longer holds, `evolve` (agent-written extensions) is removed, and the Electron renderer boundary goes with Electron. The kernel, the real computer and the absence of a permission layer stand.

Status: accepted, 2026-10-23 (owner decision on [WIVYN-22](https://linear.app/yeman/issue/WIVYN-22)). Supersedes the agent-side restrictions of [ADR-0003](0003-local-first-safety.md) and the tool gates in [SECURITY](../SECURITY.md).

## Context

Wivyn is the owner's personal agent: it should know what the owner does every day, solve everyday problems, and be a first-class coding partner. Most of the effort so far went into fencing the model in — exact-preview approvals, owner-confirmed Actions, sticky privacy markers, capability ceilings, request custody in Main — while the model itself got three read-only tools with a 32 KB read cap. Every feature crossed four bespoke layers (Engine service, contracts, Main custody, Renderer page), composed by hand in `agent.ts`.

Hermes, OpenClaw, Pi and DeepSeek Harness converge on the same shape: one long-lived process, a small durable runtime, a real computer (`read`/`write`/`edit`/`bash`), context assembled from plain files, a learning loop that writes memory and skills, and extensions for everything else. Pi Durable already provides the kernel: extensions (tools, sections, hooks, wraps, tasks), a registry that can be replaced while running, per-conversation agent configuration and `cwd`, typed documents, sub-agents, compaction and `CodingTools`.

## Decision

- **Kernel:** the Pi Durable Harness. No second runtime, scheduler or plugin host.
- **Core (always installed):**
  - `computer`: Pi Durable `CodingTools` (`read`, `write`, `edit`, `bash`) running in a `NodeExecutionEnv` at the conversation's `cwd` (default: the owner's home directory).
  - `context`: the system prompt assembled from files in the Wivyn home (`~/.wivyn`, or `WIVYN_HOME`) — `SOUL.md`, `USER.md` — plus the project's `AGENTS.md`/`CLAUDE.md` and the environment.
  - `memory`, `skills`, `evolve` (agent-written extensions, hot-reloaded): core, built in later issues. Memory is the next stage's centre.
- **Plugins:** a Wivyn plugin is a Pi Durable extension plus a small manifest. Web, MCP, routines, Inbox, channels and the like are plugins.
- **No permission layer.** Writes, shell, network and tool use are not gated. Wivyn is for the owner's own use; the agent acts directly. The Electron renderer boundary (sandbox, context isolation, narrow preload) stays, because it costs nothing and protects against rendered content, not against the agent.
- **Data starts fresh.** The desktop uses a new Engine data directory; nothing is migrated. Identity, memory, skills and extensions live as files in the Wivyn home that the agent reads and edits with its own tools; databases only index them.
- **Frozen:** Inbox, Routines, background tasks, Run now, resident tray and notifications. Their code stays but gets no new work and is hidden from the UI.

## Consequences

- The agent can damage the host. Git, the durable transcript and the owner watching the activity stream are the recovery path; there is no undo.
- `wivyn.workspace` (read-only tools) and `wivyn.actions` (owner-approved text Actions) are no longer installed; their code and the approval UI are removed in [WIVYN-33](https://linear.app/yeman/issue/WIVYN-33).
- Old databases are not opened by default; an owner who wants them points `WIVYN_DATA_DIRECTORY` at the old directory.
- Review when the agent is used by anyone other than the owner, or runs unattended on untrusted input.
