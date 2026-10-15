# Issue #41 — isolated Electron verification

Historical implementation base: `origin/main` `4b0a3cab3d2054d8e74c018f559ee710aa2927ad`.
Scope: Docker/Xvfb test infrastructure, native macOS guard, regression checks and
operator documentation. No product/runtime, Pi Durable, database, IPC or UI changes.
Existing desktop specifications are retained without skips or relaxed assertions.

Latest: [review fixes and 30-scenario integrated-main verification](review-followup.md).

Historical follow-up: [real multi-worktree concurrency, failure survival and resource measurements](concurrency.md).

## Environment

Measured 2026-10-15:

- Host: macOS 27.0.1 (26A434), Apple Silicon `arm64`.
- Host Node 22.22.3, pnpm 10.6.0.
- OrbStack 2.2.4 (2020400); Docker context `orbstack`.
- Docker client/server 29.8.2; engine Linux `aarch64`, kernel
  `7.2.9-orbstack-00391-g2b298d05fbd4`, 10 CPUs, 7.816 GiB allocated.
- Image: native Linux ARM64, Node 22.22.3 Bookworm manifest
  `sha256:2d178f2785b96dfbf62a416ca2e40f50e30150b4ff3320d706f0d96e90600eb3`.
- Application lockfile: Electron 44.7.2, Playwright 1.64.1, Pi Durable 1.2.0.

## Commands and results

| Command / method | Observed result |
| --- | --- |
| `git fetch origin main` | Fetched before creating `feat/41-isolated-electron-e2e` from `origin/main` |
| `docker context show`, `docker info`, `docker version`, `orb version` | Local OrbStack Linux ARM64 daemon available; versions above |
| `pnpm typecheck` | Pass, workspace and desktop test TypeScript |
| `pnpm test` | Pass: 153 core tests + 12 script tests (9 isolation/guard/docs + 3 lifecycle), zero failures/skips |
| `node --test scripts/e2e-isolated.test.mjs` | Pass: 9/9; exact macOS opt-in, missing CLI, unavailable daemon, build failure, successful exit, test exit 9, artifact-export failure exit 1, SIGTERM exit 143 and generated-doc exclusion |
| `pnpm smoke` | Pass: real diagnostic API boundaries |
| `pnpm build` | Pass: all workspace builds; existing nonfatal Zod annotation warnings |
| `pnpm bundle-check` | Pass: both renderer bundles exclude provider/runtime sentinel; production host excludes E2E faults |
| `node scripts/check-docs.mjs`, `pnpm run docs`, `git diff --check` | Pass after command correction: 52 Markdown files, 188 local links; generated report Markdown excluded |
| `pnpm e2e:desktop` on macOS, without opt-in | Exit 1 at guard before build/launch |
| `pnpm exec playwright test -c tests/desktop/playwright.config.ts --list` on macOS, without opt-in | Exit 1 during config import, before tests/windows; explicit-config path only (default discovery fixed in the latest follow-up) |
| Actual Docker scratch `COPY . /context/` with local output, then file assertions | Final export: 92 allowed files, required app/test/build inputs present; no `.env`, `.git`, host node_modules/dist/data, SQLite, key or credential files |
| Actual non-root Docker `unshare --user --map-root-user true` with the checked-in profile and `--network none` | Pass, exit 0; container automatically removed |
| Real intentional failing Playwright scenario, added temporarily then removed | Original 27 pass + 1 intentional failure; exit 1; failing-test screenshots/traces and HTML/JSON exported in `e2e-artifacts/run-xKjPSC/` |
| SIGTERM sent to runner after first real Electron scenario | Exit 143, interrupted=true; available artifacts/logs exported in `e2e-artifacts/run-Onnzjr/`; container and image tag removed |
| `pnpm e2e:isolated` (final complete run, temporary probe removed) | Pass: 27/27, zero skipped/flaky/unexpected, 58.914 s, exit 0; `e2e-artifacts/run-N3cBIo/` |
| `pnpm e2e:isolated` (first complete run) | Pass: 27/27, zero skipped/flaky/unexpected, 57.446 s Playwright duration, exit 0; `e2e-artifacts/run-HPpXmH/` |

The runner regression tests use a temporary fake Docker CLI to inspect command
arguments, failure propagation, exports and stop/remove calls. They do **not**
claim a real Docker test pass. Temporary fake CLI/files and their artifact folders
are removed. Actual image execution results must be read separately below.

The context probe used a temporary Dockerfile containing `FROM scratch` and
`COPY . /context/`, built with:

```sh
docker build --file /tmp/wivyn-41-context.Dockerfile \
  --output type=local,dest=/tmp/wivyn-41-context-final .
```

No host private file was read as a test input. The exported context's filenames
were checked for forbidden paths/extensions and required build/test sources.

After the final run, `docker ps -a --filter name=wivyn-e2e` and
`docker image ls --filter 'reference=wivyn-e2e*'` returned no matching containers
or image tags. Actual pass/failure/SIGTERM runs all cleaned up. Docker layer
caches and intentionally retained evidence directories remain; unrelated Docker
workloads were not stopped or changed.

## Actual artifacts and isolation checks

Both complete passing runs exported 170 PNG files each and 92 valid trace ZIP files each
(including Playwright attachment copies), plus HTML and JSON reports, build/test
logs and `result.json`. Every passing-run trace was opened with Python `zipfile` and passed
its CRC test; HTML exists and JSON reports exactly 27 expected / 0 unexpected /
0 skipped / 0 flaky. All exported files/directories belong to the invoking macOS
UID 501. Inspect the final run with:

```sh
pnpm exec playwright show-report e2e-artifacts/run-N3cBIo/playwright-report/desktop
```

During real Electron execution, `docker inspect` assertions confirmed user
`node`, empty Mounts/Binds/CapAdd, `Privileged=false`, network `none`, PID mode
unset (private namespace), IPC `private`, 1 GiB shared memory, 512-process limit
and Docker init. A local `isolation-check.json` records the configuration.
`docker top <name> -eo pid,args` contained Electron and no `--no-sandbox`.
Host `ps -axo comm` contained no repository Electron.app executable. No host
clipboard was accessed. This process check does not replace owner observation
of their input/focus or the consent-based sentinel check.

An initial image build failed with non-root `/work` EACCES (exit 1, recorded in
`e2e-artifacts/run-tTCeeB/`); assigning the work directory to `node` fixed it.
A minimal container using Playwright's old example seccomp profile failed in
runc/libpathrs before application launch. The checked-in profile now starts from
the pinned current Moby default, preserving modern syscall handling, with
exactly one added rule for `clone/setns/unshare`; structural JSON comparison
against the pinned upstream file confirms there are no other changes. The
non-root namespace probe and full Electron suite pass with this profile.
Neither failure caused a native macOS fallback or a sandbox-disabling change.

The intentional failure probe used a temporary extra specification, importing the
unchanged real `desktop` fixture, launching keyless Electron, capturing a window
and deliberately failing a string equality assertion. The 27 baseline cases still
passed (59.6 s total). The probe was removed before the final run and is not in
the PR. Failure report JSON has 27 expected / 1 unexpected / 0 skipped; failing
screenshots/trace ZIPs are present and valid. Runner `result.json` records exit 1.

The actual interruption harness sent SIGTERM to the Node runner immediately after
the first real Electron test completed. The runner returned 143 and removed its
container/image tag. `test-results/` and logs were exported, but Playwright had
not finalized HTML/JSON reports when the container stopped. Such interrupted
runs cannot be mistaken for passing ones: their own `result.json` says
`exitCode: 143, interrupted: true`. Normal and intentional-failure runs retain
complete reports. Missing final reports after hard interruption are a known limit.

## Isolation and remaining verification

The production runner uses a non-root image user, a private Xvfb display,
`--network none`, private 1 GiB shared memory, default process/IPC isolation,
`--init`, a 512-process limit and the pinned Moby default seccomp profile plus three namespace syscall allowances.
It does not mount host paths/sockets, forward host environment variables, publish
ports or add capabilities. Chromium sandbox is explicitly enabled only in the
isolated image; existing hosted Linux CI keeps its established launch behavior.
Renderer `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`
and all existing Electron security assertions remain unchanged.

No native macOS Electron run, headed/UI/debug mode, desktop automation or host
clipboard read/write was used. During implementation I incorrectly invoked
`pnpm docs` repeatedly, which opened the host browser at the npm package page
instead of validating the repository docs. The owner reported this interference.
Earlier documentation-check pass claims were invalid and are corrected here.
All subsequent docs checks use `node scripts/check-docs.mjs` or `pnpm run docs`;
the Agent policy now explicitly forbids the ambiguous command. The actual checker
initially rejected generated Playwright error-context Markdown; it now excludes
all generated E2E artifact folders, with a regression test. This browser-command
mistake was outside the Docker E2E process, and is not claimed as an interference-free
implementation session. A clipboard
sentinel was **not** installed: the Issue requires separate consent and no such
consent was given. Namespace isolation is inspectable; subjective host input/focus
and the sentinel acceptance check still require the owner's observation/consent.

Linux container E2E does not certify native macOS IME/accessibility, native OS
integration, packaging, signing or notarization. Intel/amd64 execution is not
verified locally. Debian system libraries are repository-resolved at build time;
this is not a bit-for-bit OS snapshot. SIGKILL/power loss or daemon loss can
prevent cleanup; recovery is documented in [E2E](../../E2E.md).

Existing GitHub Actions Linux `xvfb-run -a pnpm e2e:desktop` and always-upload
screenshots/traces/reports are preserved. Hosted CI results will be linked from
the PR; local results do not claim a hosted CI pass.
