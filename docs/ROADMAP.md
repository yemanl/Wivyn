# Roadmap and implementation order

Status: **plan**, not an assertion of completion. GitHub Issues become the live task backlog once the repository exists.

## 5-hour V0.1 sprint (time budget, not promise)

| Stage | Approx. budget | Exit gate |
| --- | ---: | --- |
| 0. Contracts and setup | 30 min | Engine/Web startup commands and minimal API contract validated |
| 1. Durable engine | 60 min | Real-model request, durable persistence, recover conversation on restart |
| 2. GUI vertical slice | 85 min | Real streaming chat, conversation switch, tool activity and errors |
| 3. Small coding/memory capability | 45 min | Restricted read/change with explicit approval; editable preference |
| 4. Eval and optimization | 50 min | Reproducible baseline, one measured attempt or documented blocker |
| 5. Stabilization | 30 min | End-to-end regression, README updates, known limitations documented |

Protect the final 30 minutes for regression work. Defer memory UI and advanced coding if the vertical slice is late.

## Candidate Issue sequence (create as GitHub Issues)

1. **P0-001: Bootstrap runnable monorepo and typed contracts.** Establish package scripts, TS strict mode, health API, placeholder UI, contract tests.
2. **P0-002: Implement Pi Durable engine and restart persistence.** Completed and merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4); streaming remains a GUI follow-up.
3. **P0-003: Build real GUI chat vertical slice.** First review [DESIGN-001](https://github.com/Yeman-sker/Wivyn/issues/5) and the [proposed design](DESIGN-SYSTEM.md); then P0-003A real one-conversation chat with existing snapshot API; later P0-003B streaming after a transport ADR. Multiple sessions and tool cards require backend support and separate issues.
4. **P0-004: Restricted coding tools and approvals.** Workspace allowlist, approval handling, read/limited write, safety tests.
5. **P1-005: Explicit preference memory.** CRUD, provenance, deletion and relevant context injection with tests.
6. **P1-006: Build baseline eval and hill-climb runner.** Fixed tasks, telemetry, reproducible baseline and keep/revert record.

The very first actionable Issue is defined in [Issue seed](ISSUE-SEED.md). This document is not a substitute for real Issues. Once an Issue exists, update its description rather than copying status here.

## Later phases

- Tauri wrapper after stable local GUI and engine.
- Specialist coding agent delegation through a separate adapter.
- Scheduled tasks and proactive workflows.
- Memory extraction and retrieval only after user-reviewable CRUD exists.
- Isolated self-improvement runner and restricted patch proposal process.
