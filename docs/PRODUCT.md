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
