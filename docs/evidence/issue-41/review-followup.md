# PR #42 review follow-up — integrated main and safety guards

Review: [5535834148](https://github.com/Yeman-sker/Wivyn/pull/42#pullrequestreview-5535834148).
Integrated `origin/main` **5a3ccb86a741508c8a9a073dcc1fb027310704ea** (PR #40)
into the existing `feat/41-isolated-electron-e2e` branch. Both conflicting security
and status sections were retained. No application source or desktop scenario was
changed relative to main; the shared fixture adds the safety guard and retains
this PR's explicit Chromium sandbox setting. All three automatic-memory scenarios
are unchanged. This page supersedes the earlier 27-test baseline for this tree.

## Findings addressed

- **P1 native macOS bypass:** the shared fixture calls `assertNativeE2E()` at
  module import and again before launch. Default CLI discovery without `-c`
  therefore rejects before fixture setup/windows. The macOS-only regression
  spawns `pnpm exec playwright test tests/desktop/desktop.spec.ts --list`,
  `pnpm exec playwright test -c tests/desktop/playwright.config.ts --list`, and
  `pnpm e2e:desktop`, with the native opt-in removed. All exit 1 with the guard
  message. No native GUI test is executed; opt-in/Linux behavior is checked by
  the existing pure guard test.
- **P1 integration:** main's automatic-memory functionality and all 30 actual
  Electron scenarios are present and pass under Docker/Xvfb. The merge preserves
  main's automatic extraction fixture behavior and all scenario assertions.
- **P2 source privacy:** resolve effective `DOCKER_CONTEXT` over `DOCKER_HOST`,
  then selected context, and require an absolute Unix-socket endpoint before
  daemon contact/source build. Pin every Docker command and cleanup to that
  socket. Explicit `--builder default` selects the daemon-bound docker driver;
  selected remote builders cannot redirect it. Remove child endpoint/TLS and
  `BUILDX_BUILDER`/`BUILDKIT_HOST` overrides. Regressions reject SSH/TCP contexts,
  a remote host and failed context resolution before info/build/create, and
  verify a local explicit context overrides a remote host safely. Successful
  fake builds include hostile remote builder overrides and assert their removal
  and the explicit default builder. No remote opt-in or global context mutation.

UUID container/image naming, per-run artifacts, namespace/display isolation and
scoped cleanup are preserved. Both separate-worktree and shared-worktree fake
Docker concurrency regressions still pass. Historical real two-/three-way and
failure-survivor evidence remains in [concurrency](concurrency.md); it used the
pre-PR-#40 27-test tree and is not claimed as a new 30-test concurrent run.

## Environment and commands

2026-10-15: macOS 27.0.1 arm64, OrbStack 2.2.4, Docker client/server 29.8.2,
local `orbstack` Unix socket, Linux aarch64 daemon. Node 22.22.3 / pnpm 10.6.0;
Electron 44.7.2 / Playwright 1.64.1 / Pi Durable 1.2.0 remain pinned.

| Command | Result |
| --- | --- |
| `pnpm e2e:isolated` | **30/30**, exit 0, 0 unexpected/skipped/flaky; Playwright duration 69.023 s |
| `pnpm test` | **169 core/integration + 20 script tests**, 0 failures/skips |
| `node --test scripts/e2e-isolated.test.mjs` | **17/17**, including actual macOS non-launching CLI rejection, remote endpoint/builder and concurrency regressions |
| `pnpm typecheck` | Pass, workspace and desktop test TypeScript |
| `pnpm smoke` | Pass, actual diagnostic API boundaries |
| `pnpm build` | Pass, all workspace packages; existing nonfatal Zod annotation warnings |
| `pnpm bundle-check` | Pass, both frontend bundles and production test-hook exclusion |
| `node scripts/check-docs.mjs`, `pnpm run docs`, `git diff --check` | Pass |

## Isolated artifacts and cleanup

Dedicated local output: `e2e-artifacts/run-KJNBDo/`.
Container: `wivyn-e2e-25f1e9f9-c0e3-413a-93f1-341ba502d26e`.
The build log confirms `building with "default" instance using docker driver`.
`environment.json` records the pinned endpoint, builder and daemon architecture.
`result.json` is `{"exitCode":0,"interrupted":false}`.

HTML: `playwright-report/desktop/index.html`.
JSON: `test-results/desktop-report.json`, SHA-256
`eeb24a2c355d675cce097a2e94d23ef9978d51ed256e8e58e1113d78586a2724`.
JSON start: `2026-10-15T15:47:34.445Z`; expected 30, unexpected/skipped/flaky 0.
All **269 PNGs** and **165 trace ZIPs** (including attachment copies) exported;
every ZIP passed Python `zipfile.testzip()`. HTML exists; every exported path is
owned by invoking UID 501. Logs, local inspection evidence and reports remain
in the dedicated output directory, outside Git.

Live `docker inspect` recorded user `node`, no mounts/binds/capabilities,
`Privileged=false`, network `none`, private PID/IPC, init enabled, 1 GiB shared
memory and 512 PID limit. `docker top` showed no `--no-sandbox`. Host process
inspection found no repository macOS Electron executable. Exact-container
`docker ps -a` and exact-tag `docker image ls` queries after exit were empty.
No unrelated Docker resources were stopped or pruned.

## Limits

The trusted local Docker CLI/configuration/Unix socket can itself be a deliberate
proxy; the endpoint check does not attest the daemon's physical location. No
native macOS GUI/clipboard test, host clipboard access, platform integration,
IME/accessibility or amd64 certification is claimed. New real concurrent runs
were not needed for these focused fixes; concurrency command regressions passed.
No speed/quality improvement or five-run capacity guarantee is claimed. SIGKILL,
power loss and unavailable daemon retain the documented cleanup limitations.
Hosted CI results for the pushed integrated head are recorded on PR #42; older
27-test CI evidence belongs to the previous head. No merge is authorized.
