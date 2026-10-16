# PR #61 review follow-up

Addresses the [P1 discovery finding](https://github.com/Yeman-sker/Wivyn/pull/61#discussion_r4290202695) and [P2 task-history finding](https://github.com/Yeman-sker/Wivyn/pull/61#discussion_r4290202698) on original head `18f4fb9`, within Issue #56. No merge/release or parent #52 closure.

## Reproduction and implementation

Two new connected tests in `apps/engine/src/execution-integration.test.ts` run actual Pi Durable 1.2.0 native ToolTasks through the production `openAgent` path. Both fail on the original code: [before log](before.log). The first receives both A and newly approved B; the second observes an unexpected sticky private marker after an ordinary successful tool call.

- MCP extension resolves the native invocation's verified permission ceiling through the existing dispatch policy. `McpService.listTools` intersects current owner grants with exact persisted `mcp:<serverId>:<serverFingerprint>:<toolFingerprint>` identities before projecting descriptions/schemas. `undefined` means ordinary current discovery; an explicit empty ceiling grants nothing. Model arguments supply no authority. Existing `mcp_call` dispatch identity checks remain.
- Guarded dispatch validates registered ordinary chat/ledger identity before task resolution. It therefore never acquires the absent task document for ordinary tool use. Actual hidden tasks still pass through registry/binding/status/configuration checks; existing empty task documents remain sticky private.

The MCP regression pauses a real task with only A enabled, enables B, then verifies its native discovery response contains exactly A and its B call is denied without any server call. An ordinary private chat then discovers A and B. The task-free regression invokes actual `memory_search`, verifies its successful empty result, checks no private requirement, closes the sole Engine writer, inspects SQLite read-only for zero `wivyn.tasks` documents, and boots HTTP to read the existing conversation successfully. No old marker is deleted or declassified.

## Verification

Same pinned toolchain as [original integration](../README.md): host macOS arm64, Node 22.22.3, pnpm 10.6.0; native Harness/SQLite tests use synthetic provider and local stdio fixtures only. Desktop verification uses only Docker/Linux/Xvfb through `pnpm e2e:isolated`.

| Command | Result | Evidence |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Pass; lockfile unchanged | [install](install.log) |
| Focused Engine/MCP/Tasks | 48/48 pass | [focused](focused.log) |
| `pnpm typecheck` | Pass | [typecheck](typecheck.log) |
| `pnpm test` | 347 core/module/integration + 20 script tests pass | [tests](tests.log) |
| `pnpm smoke` | Pass | [smoke](smoke.log) |
| `pnpm build` | Pass | [build](build.log) |
| `pnpm bundle-check` | Pass | [bundle](bundle.log) |
| `node scripts/check-docs.mjs` | Pass | [docs](docs.log) |
| `pnpm e2e:isolated` | 46/46 actual Electron scenarios pass; zero retries | [isolated log](electron-isolated.log), [summary](desktop-summary.json), [exit](result.json), [environment](environment.json) |

Isolated run: `e2e-artifacts/run-JDhrHt`, container `wivyn-e2e-506fe700-0caa-4645-a9b4-27deaccd1a45`, Linux aarch64 via the local OrbStack socket. Exit 0, no interruption; runner removed its container/image tag. Full fresh screenshots/traces and HTML/JSON reports remain in the ignored run directory. Existing committed selected screenshots/traces in the parent evidence directory describe the original PR run. No host GUI or clipboard automation was used.

Focused command: `pnpm exec tsx --conditions=development --test apps/engine/src/execution-integration.test.ts apps/engine/src/mcp/*.test.ts apps/engine/src/tasks/*.test.ts`.

Initial fixed-code test execution exposed a test URL typo (`/snapshot`, 404); the regression now uses the existing `/conversation` endpoint. That attempt is not represented as a pass.

## Limits

No native macOS GUI/IME/accessibility, real Brave provider, Windows, packaging, secure erasure, power-loss or performance verification. Existing task create-retry identity is retained only in-window and is not crash-proof. Trusted local MCP software remains outside an OS sandbox. Existing historical empty task documents remain private. No additional dependencies, runtime, scheduler or UI feature.
