# Current capabilities

This describes the checkout on main. Installed builds can differ. The table describes implementation
scope. See [verification](guides/verification.md) for evidence requirements and [evaluations](../evals/README.md)
for measured results.

| Area | Available | Boundary |
| --- | --- | --- |
| Desktop | Singular Wivyn personal main conversation (light bubble stream, collapsible live Mind/Schedule right sidebar, in-context Mind drill-in, and 露珠星轨 eye-tracking crown), concurrent project workspace engineering threads, pins, on-demand search, owner dock, quick panel and notifications | Sample mode uses local fixtures |
| Conversation | Streaming replies, attachments, queue, steer, stop, restart recovery, length-truncation handling, durable input provenance, candidate/final answer split, request-scoped completion evidence across steers, edit and check ordering, review settlement across restarts, and Core-owned context engineering (post-compaction working-state re-surfacing with deterministic `<read-files>`/`<modified-files>`, threshold-gated restorable tool-result clearing via `beforeRequest`, and cache-stable `mcp`/`processes` prompt sections) | [Recovery](architecture/storage.md) can repeat an interrupted provider request |
| Coding | [Durable Code Mode](DECISIONS/0039-code-mode.md) for multi-tool scripts with replay, nested completion evidence and redacted output. [Codex Multi-Agent V2 subagents](DECISIONS/0041-subagents-v2.md) (`spawn_agent`, `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`, `agent_branch`) with path addressing, shared workspace default, opt-in LayerFS `dry_run` staging, conditional full fork, durable tree mailbox, and shared-workspace completion evidence. File tools, shell, LSP, plans, questions and background processes | [Staged `dry_run` branches](architecture/conversations.md#child-work) require a project and LayerFS availability. Agent actions run with the owner's privileges |
| History | Fork, change evidence and file rewind with conflict handling | [Rewind](architecture/conversations.md#fork-and-rewind) cannot undo arbitrary shell or remote effects |
| Models | One gateway, model sync, conversation selection, title, mind, and optional subagent default slot (`subagentDefault`) | Subagents accept any user-configured model ID (`explicit model > subagentDefault > parent model`). [Legacy multi-provider files](guides/configuration.md) migrate to a single gateway |
| Tools | Skills, Web (`web_fetch` with head+tail truncation and [disk spill files](architecture/storage.md#tool-output-files)), MCP connectors (six-state health machine, connect-time `${VAR}` secret indirection and redaction guards, static cache-stable catalog and on-demand `connector_status`/`connector_discover`/`connector_call` tools with post-redaction head+tail spill files, safe single schema-refresh retry, inbound M4 event bridge), hooks and LSP | [Configure each directly](architecture/extensions.md). Installed plugin directories are ignored. |
| Mind | Typed memory (world/user_profile/behavior/workstream) with case-sensitive measurement checks, independent owner testimony, credential and contact redaction guards, evidence-aware rollback and rewind confidence adjustments, emotional context, learned self, sleep, exploration and rollback | Exploration transcripts are read-only. Forgetting does not promise secure erasure |
| Daily work | Reminders, schedule, calendar integration, event-driven silent-capable bounded routines (including inbound `connector:<name>` MCP events) with per-routine delivery routing, unified proactivity gate (IANA-timezone quiet hours, hourly/daily budgets, topic/routine overrides, digest batching, auditable ledger) and cross-module briefings (including change-detected connector health summaries) with inherited recipient restrictions, per-recipient acknowledgment, recovery of failed routine deliveries and replay-safe tool results | Calendar and external services depend on local setup |
| Connections | Telegram pairing and messaging, context and usage inspection (including cleared tool results, spill files, working-state reminders, and numeric context occupancy diagnostics) | Reported usage depends on upstream telemetry |

## Evidence limits

Fixture results establish the journeys exercised under controlled conditions. General responsiveness,
long-term recall quality and daily usability need measurements or experience on the target setup.
Reserve visual acceptance and release decisions for the owner using the running app.
