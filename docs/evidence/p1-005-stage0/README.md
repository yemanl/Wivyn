# P1-005 Stage 0: MCP dependency compatibility preflight

Related: [#52](https://github.com/Yeman-sker/Wivyn/issues/52) and
[#54](https://github.com/Yeman-sker/Wivyn/issues/54). Owner explicitly authorized
this separate preparation PR. Base: `origin/main` `3099e6b`.
No MCP feature, production registration, management DTO, UI, IPC or A/C module
is implemented here. Owner review and merge remain required before B starts.

## Dependency decision

Add only Engine dependency `@modelcontextprotocol/client` **2.3.1**, with an
exact manifest specifier and lockfile integrity. It brings exact
`@modelcontextprotocol/core` 2.3.1; its other transitive resolutions are frozen
in the lockfile. Existing Zod 4.6.7 is reused. No server SDK, v1 SDK, new
framework, global toolchain upgrade or alternate Agent runtime is added.

The installed package README identifies v2 as stable and implementing the
2026-07-28 specification; package metadata requires Node >=20. Published
ESM entrypoints are `.`, `/stdio`, and `/validators/ajv`. The latter exports
`Ajv`, so the minimal tested object-schema validation needs no extra direct
dependency. The package's published implementation bundles its validator code.

## Reproducible checks

Host: macOS arm64, Node 22.22.3, pnpm 10.6.0, TypeScript 5.9.3.
Electron: 44.7.2, embedded Engine Node 24.21.0, Linux arm64 via the existing
OrbStack Docker/Xvfb runner, with runtime network disabled and no host mounts.
Pi Durable, Pi AI and Chord remain 1.2.0.

| Check | Command | Result |
| --- | --- | --- |
| Frozen dependency install | `pnpm install --frozen-lockfile` | Passed |
| Workspace and Desktop TypeScript | `pnpm typecheck` | Passed |
| SDK published declarations | See strict declaration command below | Passed with `skipLibCheck: false` |
| SDK stdio/validator + Pi registration | `pnpm exec tsx --conditions=development --test apps/engine/src/mcp-sdk-preflight.test.ts` | Passed |
| Build | `pnpm build` | Passed |
| Full tests after build | `pnpm test` | 277 core/integration + 20 script tests passed |
| HTTP smoke | `pnpm smoke` | Passed |
| Renderer bundle boundary | `pnpm bundle-check` | Passed |
| Actual Electron utilityProcess + regressions | `pnpm e2e:isolated` | **41/41 passed**, exit 0; no skips/retries |
| Documentation | `node scripts/check-docs.mjs` | Passed |

On a clean worktree, the initial `pnpm test` passed all 277 core/integration
tests but failed one native-E2E guard script test because contracts `dist`
had not yet been built. `pnpm build` then `pnpm test` passed. No guard or
existing test was weakened.

To independently check the published SDK declarations, create a temporary
`apps/engine/.mcp-typecheck.mts` importing `Client`, `StdioClientTransport`
and `Ajv` from the three entrypoints above, then run:

```sh
pnpm exec tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022 --skipLibCheck false apps/engine/.mcp-typecheck.mts
rm apps/engine/.mcp-typecheck.mts
```

The shared `src/fixtures/mcp-sdk-preflight.ts` probe uses a synthetic JSON-RPC process implemented with
Node readline (no server dependency). Twice it connects, verifies the modern
protocol era/revision, lists one fixture tool, calls it, closes, and checks
that its PID is gone. It also rejects unexpected properties using the SDK's
AJV export and registers an explicitly unsafe synthetic tool while Pi 1.2.0
is loaded. The Desktop test runs this same test inside an actual Electron
`utilityProcess`, with external package imports resolved beside Engine's
node_modules. It checks an explicit worker completion message and exact embedded runtime
versions, then terminates the utility worker. Both tests have deadlines and
cleanup. Only synthetic data is used.

The first Electron attempt passed all 40 existing scenarios but the new
node:test-based worker timed out waiting for automatic process exit. The
fixture was corrected to call the shared probe directly, report completion
over `parentPort`, and let its owner terminate the utility process. A second
already-running attempt using the obsolete fixture was cancelled (exit 143);
it is not counted as passing evidence. The final isolated run uses the
corrected fixture. This correction changes only the test lifecycle.

Local command outputs and test totals are retained in [local-checks.txt](local-checks.txt).
[Electron result](electron-check.json) retains the runner status, report totals
and exact utility worker completion payload. Full local screenshots, traces and
HTML/JSON reports remain in `e2e-artifacts/run-A2hepK/` (not committed). The
runner removed its own container and image after exporting artifacts.

## Installed Pi Durable 1.2.0 API verification

Source of truth is the installed `@earendil-works/pi-durable/dist` declarations
and implementation, not upstream main:

- `harness/define.d.ts`: `defineTool`, `defineExtension`, `section`, `hook`.
  `createRegistry().install(extension)` and `ToolTask` load with the SDK in the
  compatibility test. Tool results use Pi's `output`, distinct from MCP's
  `content`; B must explicitly validate and project the result.
- `harness/types.d.ts:238`: `ToolRegistration.replay` is `safe | unsafe`,
  default unsafe. Native TypeBox argument validation precedes execution.
- `harness/tool.js`: initial execution durably checkpoints `phase: execute`,
  final arguments and replay policy before running the tool. Recovery reruns
  only when both stored and currently resolved policies equal `safe`.
  Otherwise it settles an interrupted failure stating the call may have
  partially run. This is not an exactly-once external-effect guarantee.
- `harness/types.d.ts:588`: `Conversation.configure`, `submit`, `abort`,
  `waitForIdle`, `watch`; `Harness.root`, `conversation`, `createConversation`,
  `submission`, `inspect`, `resume`, `abortSubmission`, `abortTask`, and
  `waitForTask` exist in the installed version. Scheduling is initially
  paused; progress-requesting APIs also resume it. Cancellation of a wait
  alone is not cancellation of the external operation.

Existing full native tests remain passing. An MCP-specific interrupted
unsafe ToolTask recovery test is still B's acceptance work; this preflight
checks API availability and source semantics, not that future implementation.

## Required notes for B and D

1. SDK defaults to legacy negotiation. The fixture explicitly pins
   `versionNegotiation: { mode: { pin: '2026-07-28' } }`; it does not silently
   test only a 2025 handshake. Modern wire tool results require
   `resultType: 'complete'`; modern tool lists also require `ttlMs` and
   `cacheScope`. SDK validates those fields.
2. Avoid unreviewed default behavior: `auto` negotiation can spawn a disposable
   sibling process; automatic input-required fulfilment and automatic list
   aggregation exist. The probe disables fulfilment, pins negotiation and
   limits list pages. These are compatibility settings, not B's final policy.
3. Installed `stdio.mjs` merges `getDefaultEnvironment()` with supplied `env`;
   an explicit `{}` does **not** remove default inherited variables. B must
   enforce its environment allowlist at the actual spawn boundary and test
   inheritance. The SDK uses `shell: false`, defaults stderr to inheritance,
   and defaults its read buffer to 10 MB. The probe uses piped stderr and a
   16 KiB read cap; neither defaults nor server claims confer authority.
4. SDK schema validation is not owner consent, executable identity validation,
   input/output budget enforcement, redaction, descendant-process isolation,
   or an OS sandbox. Those remain required B policy. Shutdown verification
   here covers only the cooperative synthetic direct child.
5. Preserve native unsafe replay for MCP calls, current owner tool identity
   checks, injectable persistence/settings, and sticky private history. D
   alone owns production bootstrap, shared exports, private IPC and HTTP
   privacy-gate integration. No production MCP API is exposed by this PR.

No provider credentials, downloaded MCP executables, real user data, remote
MCP transports or native macOS GUI runs are used. Windows, native macOS
utilityProcess certification, hostile server/resource abuse, and MCP-specific
crash recovery remain outside this compatibility evidence.
