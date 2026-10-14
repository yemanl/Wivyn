# Product definition

Status: **proposed** (2026-10-14).

## Vision

Wivyn is a **desktop-first, native-rendered**, local-first personal AI agent that evolves through user-chosen abilities. Its user-facing application is a Rust/GPUI desktop app, **not a browser-hosted chat site**. The Pi Durable agent engine runs separately in Node.js/TypeScript. Coding is one skill among many. The user controls tools, memory, permissions, and what becomes permanent.

## Product principles

1. **A companion, not a cage:** always permit user override, inspection, and exit.
2. **Grow by extension:** tools, contexts, specialist agents, and tasks must be modular.
3. **Reliable work:** persist progress, observe failures, prefer checkpointed and recoverable operations.
4. **Performance with evidence:** profile, evaluate, fix the bottleneck, rerun tests.
5. **Private by default:** minimize collection, keep data local, provide deletions and approvals.
6. **Calm visual experience:** premium, restrained UI inspired by wisteria, not visual noise.

## V0.1 user journeys (planned, not yet delivered)

- Launch a native desktop window (no browser), open the current persisted conversation, ask a real model, and see its answer. Streaming and multiple conversations remain separate, unimplemented milestones.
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
- Full, unvalidated native migration before GPUI technical spike, plugin marketplace, multi-engine distributed execution.

See [desktop product and architecture direction](DESKTOP.md). The existing React/Vite page is an engineering diagnostic, not the product UI.

## Success criteria

A real vertical slice works from local GUI to real model to persisted conversation and back, on restart, with traceable tests. Cosmetics alone do not count. The owner confirms the flow and can review any code-changing action.
