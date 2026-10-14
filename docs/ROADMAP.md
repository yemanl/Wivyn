# Roadmap and implementation order

Status: **plan**, not an assertion of completion. **Desktop-first migration supersedes the old browser-GUI sprint ordering**. GitHub Issues are the live task backlog.

## Superseded planning note

The following historical five-hour sprint table is not the active priority order. **Do not implement its browser-first GUI items without a new Desktop Issue.** The source of truth for the native pivot is [DESKTOP](DESKTOP.md) and [ADR-0006](DECISIONS/0006-native-desktop-gpui.md).

## 5-hour V0.1 sprint (historical, not active)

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
2. **P0-002: Implement Pi Durable engine and restart persistence.** Issue #3 implements pinned versions, SQLite, submit/snapshot adapter, request IDs, smoke and restart tests in a branch pending owner review. Streaming remains a GUI follow-up.
3. **P0-003: Native desktop validation first.** Verify GPUI window, Chinese IME, long text and process IPC to the existing Pi Durable Engine before any formal chat UI implementation. See [desktop policy](DESKTOP.md). Desktop chat, streaming, multi-session, and tool cards are separate follow-ups.
4. **P0-004: Restricted coding tools and approvals.** Workspace allowlist, approval handling, read/limited write, safety tests.
5. **P1-005: Explicit preference memory.** CRUD, provenance, deletion and relevant context injection with tests.
6. **P1-006: Build baseline eval and hill-climb runner.** Fixed tasks, telemetry, reproducible baseline and keep/revert record.

The very first actionable Issue is defined in [Issue seed](ISSUE-SEED.md). This document is not a substitute for real Issues. Once an Issue exists, update its description rather than copying status here.

## Active desktop-first next steps

1. **SPIKE-001:** First macOS ARM64 GPUI + Pi Durable PoC delivered [Draft PR #10](https://github.com/Yeman-sker/Wivyn/pull/10), with native window, IPC and real measurements; **No-Go** for product adoption due to native IME, accessibility and 10k scrolling gaps. **Next: [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11)** to close or explicitly fail those gates and ambiguous-message retry correctness.
2. **Desktop packaging validation only if renderer is approved.** Bundled Node runtime/Engine and Rust host, launch without pnpm or a browser, process lifecycle and restart recovery.
3. **Desktop real chat.** Build a trustworthy one-conversation workflow on accepted GUI/Engine IPC, then add incremental streaming under a separate protocol ADR.
4. **Only then:** permissions/tools, memories, tasks and other extensions with tests and approval gates.

## Later phases

- Native GPUI packaging after successful PoC; Tauri/web wrapping is not the chosen primary desktop stack.
- Specialist coding agent delegation through a separate adapter.
- Scheduled tasks and proactive workflows.
- Memory extraction and retrieval only after user-reviewable CRUD exists.
- Isolated self-improvement runner and restricted patch proposal process.
