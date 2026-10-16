# PR #61 second-round discovery RPC correction

Addresses the [remaining P1 review](https://github.com/Yeman-sker/Wivyn/pull/61#discussion_r4290337222) on head `e8d2965`, within Issue #56. The first follow-up correctly filtered projected tool output but still sent discovery requests to ungranted servers. Its `tools/call` counter could not detect `tools/list` requests.

## Implementation and connected native regression

The production change adds one server skip before `discover`: a task-scoped list must have at least one intersection between that server’s current persisted `grant.tools` and exact task `mcp:<serverId>:<serverIdentity>:<toolIdentity>` permissions. No intersection, including an empty task ceiling, means no server identity refresh/discovery RPC. Ordinary private chat supplies no task ceiling and retains its current connected-server discovery. The existing post-discovery exact fingerprint filter remains, so changing returned schemas cannot inherit old tool consent.

The native regression uses two independent synthetic stdio servers with separate directories/control files/counters. The fixture records `tools/list` attempts before its malformed-wire/failure path, separately from existing `tools/call` execution counts. For both healthy B and B configured to emit invalid wire data:

1. Enable A only; create a real background task and hold its model response.
2. Globally enable/connect/approve B, record both servers’ discovery counts, then optionally make B fail future requests.
3. Release the task into real native `mcp_list_tools` and forbidden B `mcp_call` ToolTasks. A’s discovery count increases by one; B’s remains unchanged; the result contains exactly A. B invocation remains denied and neither server receives a tool call. B’s potential failure does not spoil A’s result.
4. Restore B’s healthy fixture response and run ordinary private chat discovery. Both server counts increase by one and both A/B tools appear. No reconnect is needed because the task never contacted B.

Both variants fail against the previous production code: B receives a third `tools/list` instead of retaining the two owner-management requests. See [before log](before.log). They pass after the single-line policy fix. Existing task-free history/HTTP and all earlier policy regressions remain.

## Verification

Host macOS arm64, Node 22.22.3, pnpm 10.6.0; Pi Durable/Pi AI/Chord 1.2.0, MCP client 2.3.1, Electron 44.7.2 and Playwright 1.64.1 remain pinned. No real provider credentials, private user data or external MCP service is used.

| Command | Result | Evidence |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Pass; lock unchanged | [install](install.log) |
| Focused Engine/MCP/Tasks | 49/49 pass | [focused](focused.log) |
| `pnpm typecheck` | Pass | [typecheck](typecheck.log) |
| `pnpm test` | 348 core/module/integration + 20 script tests pass; exit 0 | [tests](tests.log) |
| `pnpm smoke` | Pass | [smoke](smoke.log) |
| `pnpm build` | Pass | [build](build.log) |
| `pnpm bundle-check` | Pass | [bundle](bundle.log) |
| `node scripts/check-docs.mjs` | Pass | [docs](docs.log) |
| `pnpm e2e:isolated` | 46/46 actual Electron scenarios pass, zero skips/retries; exit 0 | [isolated log](electron-isolated.log), [summary](desktop-summary.json), [exit](result.json), [environment](environment.json) |

Isolated run: `e2e-artifacts/run-ffi0Pl`, container `wivyn-e2e-fcb0adf8-1608-41be-bf39-a412e280842b`, Docker Linux aarch64/private Xvfb through the local OrbStack socket. The runner removed its container/image tag after exporting artifacts. Full fresh HTML/JSON reports, screenshots and traces remain in that ignored run directory; selected committed screenshots/traces in the parent evidence directory are historical integration evidence. No native host GUI/clipboard automation.

Focused command: `pnpm exec tsx --conditions=development --test apps/engine/src/execution-integration.test.ts apps/engine/src/mcp/*.test.ts apps/engine/src/tasks/*.test.ts`.

A combined verification shell hit its 60-second command limit during script tests after all 348 core/module/integration tests had passed. The complete `pnpm test` command was restarted separately; an interrupted attempt is not treated as a full pass.

## Limits

The change is scoped to MCP task discovery policy and synthetic request-count evidence. No new dependency/runtime/UI feature or retry behavior. Existing unsafe replay, sticky private history, exact owner Action approval, current permission checks and in-window-only create retry identity remain. Native macOS GUI/IME/accessibility, Windows, real Brave/provider services, packaged release, hostile-process isolation, power-loss durability, secure erasure and performance are unverified. No merge/release or parent #52 closure.
