# Issue #15 — real Electron workspace preview evidence

**Design exploration; owner approval pending.** The foundation is merged PR #14. The primary [reading workbench and alternative concept](../../DESIGN-PREVIEW.md) are proposed directions, not an accepted brand system.

This gallery is the **preserved first iteration** at `b78b431`. Current refinement, side-by-side comparisons and verification are in the [Issue #17 gallery](../issue-17/README.md). The nine-test record below describes the earlier iteration.

## Reproduce

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm typecheck
pnpm test
pnpm smoke
pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
pnpm e2e:desktop
```

Local environment: macOS ARM64, Node 22.22.3, pnpm 10.6.0; pinned Electron 44.7.2, embedded Node 24.21.0, Playwright 1.64.1 and Pi Durable/Pi AI/Chord 1.2.0. Actual version/process metrics are attached to every fixture launch.

The gallery contains actual Electron **client-area** captures; OS-owned native titlebar remains intact but is outside Playwright page screenshots. Light/dark are selected via Electron `nativeTheme.themeSource`, with the renderer media query checked, rather than recoloring static mockups. Window dimensions name the real BrowserWindow outer size; client area is smaller by the native frame. System mode in production follows OS preferences. Forced-color/reduced-motion screenshots use Chromium media emulation inside the actual Electron window and do not establish OS accessibility certification.

All screenshot text is public synthetic fixture content, supplied by a loopback deterministic HTTP provider through the real Pi Durable Harness and temporary engine-owned SQLite. No real cloud provider or developer `.env` is loaded. No SQLite store, private journal or user transcript is committed or uploaded.

## Verification record

Local verification on macOS ARM64: frozen install, typecheck, unit/integration/lifecycle tests (9 TypeScript + 3 lifecycle), HTTP smoke, build, bundle boundary and docs check passed. `pnpm e2e:desktop`: **9 passed, 0 failures/skips/retries**. This is a test-run observation, not a speed claim. The retained six foundation scenarios cover persistence, full restart, lost ACK, same-ID unadmitted retry, safe provider failure/disconnect, interrupted-work resume, cleanup and security. Three new workspace scenarios cover keyboard input/selection/focus, synthetic IME guards, nativeTheme light/dark, native window resizing, long multiline wrapping, independent transcript scroll, reading-position preservation, plain-text rendering and forced-color focus.

The fixture clears Playwright's default light-scheme override with `page.emulateMedia({ colorScheme: null })` before checking real `nativeTheme` changes. NativeTheme changes and renderer media queries agree for light/dark in the passing run. Initial failed runs exposed an ambiguous heading selector after restart and the automation theme override; those fixture issues were fixed. No test retries are enabled.

Hosted CI evidence is linked in the Draft PR after the run completes.

## Screenshot gallery

Default window 900×700, light/dark, actual completed response:

![Light answered workspace](answered-light-900.png)

![Dark answered workspace](answered-dark-900.png)

Compact native window 760×560; history scrolls independently of the visible editor:

![Compact light workspace](answered-light-760.png)

![Compact dark workspace](answered-dark-760.png)

Initial and readiness:

| Keyless initial history | Ready / empty |
| --- | --- |
| ![Keyless](keyless.png) | ![Ready](ready-light-900.png) |

Durable admission and exceptions:

| Admitted / awaiting committed answer | Safe provider failure |
| --- | --- |
| ![Pending](pending.png) | ![Failed](failed.png) |
| Disconnected / retained ordinary draft | Ambiguous admission / retained original |
| ![Disconnected](disconnected.png) | ![Unknown admitted](ambiguous-admitted.png) |

Recovery and reading:

| Absent admission / same request retained | Restored original / retry available |
| --- | --- |
| ![Unknown unadmitted](ambiguous-unadmitted.png) | ![Retry after reopen](restored-retry.png) |
| Keyless reopen / committed answer preserved | Long history / reading old content |
| ![Recovered](answered-recovered.png) | ![Reading position](long-history-reading-760.png) |

![Forced colors keyboard focus](forced-colors-focus.png)

Reports/traces are generated in `test-results/` and `playwright-report/`; hosted CI uploads them as `electron-desktop-e2e` with seven-day retention. Committed representative PNGs will remain inspectable after that artifact expires.

## Limits

No physical Chinese Pinyin candidate popup/commit, VoiceOver/screen-reader test, Windows support certification, installer/ASAR/signing, 1k/10k virtualization/stress or speed/quality comparison was performed. The alternative is a written sketch only. Ordinary drafts survive disconnect while open, not quit; ambiguous drafts retain the existing journal/reconciliation behavior. No automatic Engine restart or crash-lock reclamation is added.

**Stop at the Draft PR for owner visual review. Do not merge or label this direction accepted.**
