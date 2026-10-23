# Product definition

Status: **desktop-first product direction accepted** (2026-10-14); features below remain planned until verified.

## Vision

Wivyn is a **desktop-first** local personal AI agent that evolves through user-chosen abilities. The selected product GUI is **Electron + React/TypeScript**, with a mandatory **Pi Durable Node/TypeScript Agent Engine**. Its UI is a local packaged desktop window (Chromium rendering), **not** a browser-hosted product. Automated *real desktop* Playwright E2E is a first-class acceptance gate. Coding is one skill among many. The user controls tools, memory, permissions, and what becomes permanent.

## v2 direction (2026-10-23)

Wivyn is the owner's personal agent: it knows what the owner does every day, solves everyday problems, and is a first-class coding partner. It is grown, not configured: a real computer, context from plain files, memory and skills it writes itself, and extensions it can build for itself. The agent acts directly, without approval gates ([ADR-0014](DECISIONS/0014-v2-architecture.md)). Older journeys and scope notes below are history where they conflict.

## Product principles

1. **A companion, not a cage:** always permit user override, inspection, and exit.
2. **Grow by extension:** tools, contexts, specialist agents, and tasks must be modular.
3. **Reliable work:** persist progress, observe failures, prefer checkpointed and recoverable operations.
4. **Performance with evidence:** profile, evaluate, fix the bottleneck, rerun tests.
5. **Private by default:** minimize collection, keep data local, provide deletions and approvals.
6. **Calm visual experience:** premium, restrained UI inspired by wisteria, not visual noise.

## V0.1 user journeys (planned, not yet delivered)

- Launch a desktop window, open the one currently supported persisted conversation, ask a real model, see its committed response, close/reopen the app and recover history. Multiple sessions and streaming are separate later milestones.
- Inspect streamed tool calls and tool results without freezing the UI.
- Restart the engine and recover committed conversation state.
- Perform a restricted, reviewable code inspection or small modification.
- Store, inspect, and delete an explicit user preference.
- Run a baseline regression/eval and read its saved report.

## Out of scope for initial sprint

- Autonomous self-modifying production deploys.
- Unrestricted computer control or permissionless shell access.
- Full IDE, multi-user server, mobile clients, collaborative accounts.
- A fully automated memory extraction service or large vector database.
- A preemptive native Rust/GPUI rewrite; future renderer migration requires measured performance evidence and equivalent automated E2E.
- Plugin marketplace, multi-engine distributed execution, and unmeasured native renderer replacement.

## Success criteria

A real vertical slice works from local GUI to real model to persisted conversation and back, on restart, with traceable tests. Cosmetics alone do not count. The owner confirms the flow and can review any code-changing action.


## P1-005D review-branch capability journeys

The desktop's existing Skills & actions panel provides Web opt-in/revocation status, trusted local MCP management and user-created background tasks. A task can research public text, read an individually approved MCP tool, synthesize a report and propose a workspace text Action; only exact owner approval publishes the file. Tasks stay separate from ordinary chats and survive full app restart with the same public identity and committed answer. Quitting the app stops work until reopen. Missing provider leaves a truthful queued task; ambiguous effects require attention, and cancellation cannot undo an operation.

Capabilities remain bounded and private by default. Web installation requires explicit Engine provider configuration and restart. Local MCP processes are trusted software, not OS-sandboxed; read-only attestation is not a guarantee. Provider disclosure, retained-history privacy and existing memory/Skills/Actions approval controls remain. See [current implementation and evidence](STATUS.md#p1-005d-execution-integration-issue-56-merged-pr-61); owner review is still required.


## P1-006D proactive journeys on the integration branch

The owner asks an ordinary private chat to propose a plan, reviews exact time/zone/instructions/tool selections/allowance, and explicitly confirms it. Wivyn can execute the due work while its Renderer is absent when resident mode and a working tray retain the existing Engine. A persistent Inbox exposes results, blocked/missed runs and approval requests after reopen. Viewing never approves or marks read; the owner explicitly manages read/hidden state, opens exact Action review, or stages an untrusted result excerpt in a new chat draft and presses Send.

Plans can be revised through a fresh preview, paused/resumed, ended and run now. Task history is paged beyond the old lifetime cap, with independent result lookup, archive/restore, cancellation, inspected attention closure and explicit new-attempt review. Resident/notification settings default OFF. Full Quit stops work until reopen; sleep/reopen reconciles elapsed time under the frozen missed-run rules. No login startup, guaranteed OS delivery, wake execution or automatic MCP reconnect exists. See current branch evidence; owner acceptance remains pending.
