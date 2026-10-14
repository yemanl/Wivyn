# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: documentation-only bootstrap.** No application has been built or validated by this scaffold.

| Capability | State | Evidence |
| --- | --- | --- |
| Product direction and initial ADRs | Documented | `docs/PRODUCT.md`, `docs/DECISIONS/` |
| Doc validation script | Implemented in scaffold | `node scripts/check-docs.mjs` |
| Shared transport contract | Proposed | `docs/CONTRACTS.md` |
| React GUI | Not implemented | `apps/web/README.md` |
| Node/Pi Durable engine | Not implemented | `apps/engine/README.md` |
| Real model chat | Not implemented | No executable engine yet |
| SQLite persistence/restart recovery | Not implemented | No tests yet |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Requirements only |
| Evaluation runner and measured baseline | Not implemented | `docs/EVALS.md` |
| Tauri desktop build | Deferred | Roadmap only |

## Updating this page

Every implementation PR must replace affected rows with observed results and a linked PR, commit, or test command. Do not mark a feature implemented for a mock UI or a draft design. Never claim a performance target was achieved without benchmark output.

## Current blockers

- Remote GitHub repository must be created manually because the currently available connector supports editing repositories but not creating them.
- Node GUI and engine source code are intentionally not included until the first Codex Issue is assigned.