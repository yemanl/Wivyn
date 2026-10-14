# Desktop E2E verification

**Status:** six actual Electron foundation scenarios merged in [PR #14](https://github.com/Yeman-sker/Wivyn/pull/14). Issue #15 preserves them and adds three actual-window workspace scenarios in this review branch; see the [preview evidence](evidence/issue-15/README.md). Issue #17 adds a fourth workspace test for client-area ratios, native content sizing, real clipboard paste/4k cap, single keyboard outline, Info disclosure and a focused/unfocused screenshot matrix; [refinement evidence](evidence/issue-17/README.md). Local macOS results and hosted Linux results are recorded in [evidence](evidence/issue-13/README.md). Issue #18 retains all ten scenarios and adds an assertion for exactly one real active conversation context; [current temporary-shell screenshots](evidence/issue-18/README.md). PR #20 security review adds one granted-workspace/private-IPC scenario, preserving the original ten (eleven total). Release packaging, Windows and native Pinyin verification remain separate gates.

## Reproduce

Use Node 22.22.3 and pnpm 10.6.0 for the development toolchain:

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm e2e:desktop
# Linux GUI session supplied by Xvfb:
xvfb-run -a pnpm e2e:desktop
```

The one E2E command builds contracts, existing HTTP Engine/web diagnostic, local React renderer and Electron main/preload. It additionally builds a separate test host for fault cases and executes `tests/desktop/desktop.spec.ts` and `tests/desktop/workspace.spec.ts`. Electron 44.7.2 and Playwright 1.64.1 are pinned in the lockfile. Playwright's Electron API is **experimental**.

Every launch calls `_electron.launch` and `firstWindow`, using built local assets and the actual Electron executable. It never uses `page.goto` against Vite, mocks `window.wivyn`, or replaces Pi Durable with a fake store. The offline chat-completions fixture supplies model responses through the real Pi Durable 1.2.0 Harness and engine-owned node:sqlite in Electron utilityProcess. Embedded Node is 24.21.0; no system Node child runs the desktop Engine. Development launches this same built app.

## Assertions

| Scenario | Observable verification |
| --- | --- |
| Boot/keyless/security | Actual window, readable conversation, disabled sending, sandbox/context isolation, no require/process/raw IPC; CSP blocks HTTP; popup/permission/navigation denial; malformed submit and extra-window sender rejected |
| Answer/restart | Role-based composer sends synthetic input; committed answer appears; full Electron+Engine quit and keyless relaunch restores same UUID and answer; one model call |
| Lost ACK after admission | Test host drops actual Engine submit response and pauses snapshots; original normalized draft/UUID remains on disk/UI; quit/reopen reconciles; same-ID bridge retry yields one turn and one answer/model call |
| Absent admission | Test host fails before worker submit; relaunch restores original payload; UI Retry admission uses original UUID; one committed turn/model call |
| Failure/disconnect | Actual provider 401 becomes safe visible failure; gracefully terminated Engine produces disconnected state and disables sending; unsent draft remains |
| Interrupted model work | Held provider yields real admitted/pending state, never a fake answer; Shift+Enter/Enter paths; full quit/reopen resumes same turn and commits answer; two provider calls are expected for interrupted work |
| Workspace keyboard/theme/size | Real nativeTheme light/dark checked in the renderer after clearing automation's default override; BrowserWindow 900×700 and 760×560; focus/tab, selection/editing, Enter/Shift+Enter and synthetic composition/229 guards |
| Workspace reading/safety | Long multiline real persisted turns, visible fixed composer, independent scroll and preserved position during durable updates; Latest messages; HTML-like provider output rendered as text |
| Workspace accessibility media | Forced-color / reduced-motion media emulated in actual Electron; visible 2px focus outline; not native OS accessibility certification |
| Granted Workspace/private IPC | Real model-issued read through utilityProcess returns the synthetic file fact; native no-Origin HTTP remains unavailable; keyless private-IPC restart retains the same request/history |
| Cleanup (app close, native window close, main SIGTERM) | Main, renderer, GPU/network and Engine PIDs exit; Engine ownership lock disappears before relaunch; fixture server closes and isolated data is removed |

The fault flags are compiled into `main-e2e.js` only. The production `main.js` excludes them and preload never exposes a fault operation. Screenshot/trace fixtures contain only public synthetic prompts, a fake offline key and isolated temporary paths. The fixture launches from temporary cwd with an allowlisted environment, so it cannot load the developer's root `.env`.

Use accessible role/name locators and observable conditions; no fixed sleeps or test retries hide failures. Ordinary unsent drafts are not persisted across quit; ambiguous submissions are persisted and reconciled. No automatic stale-lock deletion occurs.

## CI and artifacts

The `desktop-e2e` GitHub Actions job installs the pinned Electron binary and runs `xvfb-run -a pnpm e2e:desktop` on `ubuntu-latest` for pushes and pull requests. `verify` retains frozen install/typecheck/test/smoke/build/bundle/docs gates. The artifact `electron-desktop-e2e` uploads `test-results/` and `playwright-report/` even on failure, with seven-day retention. Foundation run/job links are in [Issue #13 evidence](evidence/issue-13/README.md); preview evidence and current run/job links are in [Issue #15 evidence](evidence/issue-15/README.md) and its Draft PR.

Each fixture captures screenshots and context traces before close, plus runtime and whole process-tree metrics JSON. HTML report: `playwright-report/desktop/index.html`; machine-readable report: `test-results/desktop-report.json`. Inspect with:

```sh
pnpm exec playwright show-report playwright-report/desktop
pnpm exec playwright show-trace <test-results/desktop/.../trace-1.zip>
```

Only upload traces from the isolated offline fixture. User sessions, real secrets, SQLite stores and private prompts must not be included.

## Limits and measurement

macOS ARM64 local GUI smoke is exercised by this same actual Electron suite; it is not OS-level Pinyin/screen-reader certification. DOM fill or key input does not prove native candidate-popup placement or commit behavior. Separate OS GUI/manual verification is required for native IME, screen readers, arbitrary OS dialogs, Windows and distribution.

1k/10k transcript scrolling, long-list responsiveness, installer/ASAR/signing/notarization and automatic worker restart are follow-ups. No framework speed or model-quality claim is made. Startup and process-tree memory attachments are readiness observations under Playwright, not cold-start/idle budgets; [EVALS](EVALS.md) defines the methodology.

Official references: [Playwright Electron API](https://playwright.dev/docs/api/class-electron), [Electron security](https://www.electronjs.org/docs/latest/tutorial/security/), [utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process).
