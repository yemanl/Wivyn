# Actual implementation status

Last reviewed: **2026-10-14**.

**Status: runnable local connection skeleton implemented on the Issue #1 branch, pending owner review and merge.** No model or durable agent integration is claimed.

| Capability | State | Evidence |
| --- | --- | --- |
| Pinned monorepo tooling | Implemented in this branch | Node 22.22.3, pnpm 10.6.0, `pnpm install --frozen-lockfile` |
| Doc validation | Implemented | `node scripts/check-docs.mjs` |
| Shared transport contract | Implemented for skeleton only | `packages/contracts/src/index.ts`, `pnpm test` |
| React GUI | Actual health polling, retry, disconnected state | `pnpm dev`, browser reproduction in [README](../README.md) |
| Node engine | Loopback health and validated HTTP 501 submission stub | `pnpm smoke` |
| Dev lifecycle | Starts both services, stops on signal or startup failure | `scripts/lifecycle.test.mjs`, `pnpm test` |
| CI | Configured; hosted result must be checked on PR | `.github/workflows/ci.yml` |
| Real model chat / Pi Durable | Not implemented | Follow-up P0-002 |
| SQLite persistence/restart recovery | Not implemented | No durable admission or storage |
| Coding tools and approvals | Not implemented | Security policy only |
| Long-term memory | Not implemented | Requirements only |
| Evaluation runner and measured baseline | Not implemented | `docs/EVALS.md` |
| Tauri desktop build | Deferred | Roadmap only |

## Verification and limitations

Root docs, typecheck, test, API smoke, and build commands validate the skeleton. The tests run a real HTTP engine and cover invalid input, untrusted origins/hosts, body limits, and process cleanup. The production bundle sentinel check guards against accidental key exposure. See [run instructions](../README.md).

Pi Durable signatures have not been validated because this Issue installs no Pi dependencies. The HTTP rejection envelope is ephemeral, has `seq: 0`, and provides no persistence, deduplication, replay, or streaming semantics. Windows process cleanup, screen-reader behavior, and hosted CI remain unverified locally. Browser screenshots and exact executed test results belong in the PR evidence.
