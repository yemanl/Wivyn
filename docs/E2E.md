# Desktop E2E verification — required development gate

**Status: acceptance protocol for future implementation, not passing tests today.**

**Definition:** Agent-driven E2E means Codex/Claude Code can, without human clicking, **build and launch a real Electron desktop application** under a CI-supported display session, locate controls by accessible role/name, drive interactions, wait for the **actual Pi Durable/SQLite result**, screenshot/trace the failure and exit without orphaned processes.

## Initial implementation goal

The first scoped Electron issue must provide `pnpm e2e:desktop` (or equivalently named documented root command) that executes all steps from a clean checkout after the pinned install and app build. Prefer `@playwright/test` with `playwright`'s `_electron.launch` and `ElectronApplication.firstWindow()`. This API is currently described as *experimental* by Playwright; **pin a compatible Playwright/Electron pair** and demonstrate it working instead of assuming it works.

E2E is run against a release-like **Electron main and renderer**, not `page.goto` on the old Vite dev page. Linux GitHub Actions uses a real virtual display (e.g. `xvfb-run`); macOS physical GUI/IME smoke is a separate explicit check. No network API key is needed.

## Required first real-desktop tests

| Test | Assertion |
| --- | --- |
| Boot / native window | `_electron.launch` successfully opens Wivyn, window is ready, process is Electron |
| Readiness | Engine connected vs model not configured are distinct; no false working Agent |
| True durable answer | Offline deterministic provider works through real Pi Durable and SQLite; React shows committed answer, not an optimistic fake |
| Restart | Closing and relaunching with the **same isolated test data directory** recovers conversation identity and committed answer |
| Lost admission response | Inject safe test-only dropped ACK **after durable commit**; UI reconciles snapshot and retries same requestId and text. Exactly one user turn and answer |
| Failure / crash | Kill or stop Engine; UI shows disconnected, retains draft/committed data and does not crash or claim success |
| Long text | Use 1k/10k synthetic rows, real wheel scrolling and screenshot both ends without clipping; verify responsive input |
| Interaction | Keyboard navigation, Enter/Shift+Enter/IME composition semantics where automatable; accessible role/name locators |
| Cleanup | Every desktop, Engine, fixture process and temporary DB is cleaned after a test; no lock leak on graceful exit |
| Security | Renderer cannot access Node APIs, raw ipcRenderer or provider keys; navigation/permission boundaries fail closed |

These are a **roadmap of E2E assertions**. If the initial scope cannot deliver every long-list/IME case, split into following Issues but never claim unimplemented behavior is validated. At minimum the very first slice must prove boot, answer, restart, renderer isolation and cleanup in CI.

## Evidence requirements

- On success: test output and CI job links; key per-test timings and baseline environment.
- On failure: Playwright trace, screenshot, logs with secrets and chat fixtures sanitized. Store sensitive runtime files under system temp, not the repository.
- Every test runs offline with deterministic fixtures and unique temp SQLite directory. Engine has exclusive ownership and model provider fake fixture only; no real key, no external model dependency.
- DOM controls have accessible names; use role-based locators and explicit state assertions. Avoid brittle pixel selectors/sleeps and blind retries; prefer waiting on stable state.
- macOS Chinese Pinyin candidate window and arbitrary OS dialogs may not be controlled by Playwright Chromium locators: require separate macOS-specific desktop automation/manual gate and clearly label it. A `fill("你好")` test **does not prove Pinyin IME compatibility**.
- CI smoke should run on pull requests automatically, not just developer laptops. Upload trace/screenshot only where privacy-safe, with retention limit.
- For crashes/ambiguous ACK, test hooks must be scoped to test mode with explicit gating; no production endpoint to force crashes or inject answers.

## Performance and future migration

Track entire Electron process tree **including Pi Durable Engine**, not only renderer JS heap: warm/cold readiness, idle RSS and CPU, scroll frame times on synthetic 1k/10k records, and result-to-render latency. Record machine and methodology. Do not present browser-only or standalone GPUI numbers as proof of Electron performance.

Real Electron + Playwright testing remains the contract even if renderer or packaging is later refactored. New code without an automatable E2E path is not considered a complete desktop UI feature.

Official references: [Playwright Electron API](https://playwright.dev/docs/api/class-electron), [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security/).
