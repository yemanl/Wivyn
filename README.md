# Wivyn

> Grows with you.

**Wivyn** is a local-first, GUI-first personal AI agent designed to grow through explicit tools, editable memories, durable tasks, and measured improvements. Its visual identity is inspired by purple wisteria.

**Current status: documentation scaffold only.** No working UI, engine, model integration, or benchmarks are claimed in this repository yet. See [Status](docs/STATUS.md).

## Direction

- A personal agent, not just a coding agent. Coding is an expandable capability.
- A responsive graphical interface is the primary experience.
- The agent must be observable, interruptible, and safe by default.
- Performance is measured before optimization.
- Human-reviewed evaluation and pull requests precede any self-improvement rollout.

## Proposed stack (not yet implemented)

React + TypeScript + Vite for a local GUI, Node.js + Pi Durable + Pi AI for the engine, SQLite persistence, and a shared typed transport contract. A Tauri desktop shell may follow after the browser-based vertical slice works.

Pi Durable is experimental: isolate its API behind an internal adapter and pin tested versions.

## Project documents

Start with the [documentation index](docs/README.md). For contributors and coding agents, read [AGENTS.md](AGENTS.md) first. Current and planned capabilities must never be conflated.

## Development workflow

1. An approved GitHub Issue defines scope, acceptance criteria, constraints, and tests.
2. Codex works on a dedicated branch or worktree and opens a pull request.
3. CI and reproducible evidence validate correctness, safety, and performance.
4. The owner approves and merges. Issues close only after acceptance.

See [Workflow](docs/WORKFLOW.md), [Roadmap](docs/ROADMAP.md), and [Evaluation](docs/EVALS.md).

## Repository layout

```text
apps/web/                 React GUI (placeholder)
apps/engine/              Node.js agent engine (placeholder)
packages/contracts/       Transport types (placeholder)
packages/evals/           Quality and performance evaluations (placeholder)
docs/                     Product, architecture, decisions, status, governance
.github/                  Issue, PR, and CI templates
scripts/                  Documentation checks
```

## Bootstrap

See [docs/BOOTSTRAP.md](docs/BOOTSTRAP.md) to create the remote repository, upload the scaffold, and establish the first Issue. The only currently runnable check is `node scripts/check-docs.mjs`.

## References

- [Pi Durable source](https://github.com/earendil-works/pi/tree/main/packages/durable)
- [MonoCode GUI reference](https://github.com/hardbeat920/monocode)
- [Zeron GUI reference](https://github.com/zeronsh/zeron)

This is a private, experimental personal project. Nothing here is a claim of production readiness.
