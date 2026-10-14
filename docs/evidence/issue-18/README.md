# Issue #18 — temporary MonoCode-inspired shell

**Current gallery, superseding the unapproved Reading Workbench appearance.** Implemented on PR #16 from remote head `b2de1e6`; PR remains Draft and unmerged. [Issue #18](https://github.com/Yeman-sker/Wivyn/issues/18) authorizes one practical iteration, with Agent tools/reliability next and complete UI/UX redesign deferred.

Compared with MonoCode's [README screenshot at `904289f`](https://github.com/hardbeat920/monocode/tree/904289f497f7f87fa5cdb604ceeef1b16fe1deaf), Wivyn now uses neutral charcoal surfaces, compact desktop context, fine workspace boundaries and a bordered bottom composer. Only the actual saved Conversation is represented. No reference branding, glass/transparent window, multi-session navigation, project tree, terminal or unimplemented tool panels were imported; Electron and the native titlebar remain.

## Actual Electron captures

These six images come from `_electron.launch` / `firstWindow` tests against the built local renderer, actual Pi Durable 1.2.0 Harness and engine-owned SQLite. All text is public synthetic fixture text. macOS ARM64 Retina client captures are 2× density; outer window sizes below include the native titlebar, which Playwright's page capture excludes. Light/dark are actual Electron nativeTheme settings with renderer media-query verification.

| Outer window | Dark | Light |
| --- | --- | --- |
| Normal 900×700, answered | ![Dark normal](answered-dark-900.png) | ![Light normal](answered-light-900.png) |
| Compact 760×560, answered | ![Dark compact](answered-dark-760.png) | ![Light compact](answered-light-760.png) |

| Actual pending (admitted, no committed answer) | Actual provider failure (no saved answer) |
| --- | --- |
| ![Pending](pending.png) | ![Failure](failed.png) |

## Before / after

Old images are explicitly **superseded**; they remain available as history rather than current design alternatives.

| Superseded Issue #17 | Current temporary shell |
| --- | --- |
| ![Before dark normal](../issue-17/refined-answered-dark-900-focused.png) | ![After dark normal](answered-dark-900.png) |
| ![Before light compact](../issue-17/refined-answered-light-760-focused.png) | ![After light compact](answered-light-760.png) |

## Validation

Local environment: macOS ARM64, Node 22.22.3, pnpm 10.6.0, Electron 44.7.2 / embedded Node 24.21.0, Playwright 1.64.1; Pi Durable/Pi AI/Chord 1.2.0. No new dependencies or host/runtime/security changes.

| Command | Local result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed, unchanged lockfile |
| `pnpm typecheck` | Passed |
| `pnpm test` | Passed: 9 TypeScript + 3 lifecycle tests |
| `pnpm smoke` | Passed |
| `pnpm build` | Passed, existing nonfatal Zod annotation warnings |
| `pnpm bundle-check` | Passed |
| `node scripts/check-docs.mjs` | Passed |
| `pnpm e2e:desktop` | 10 passed in 21.1s; 0 failed/skipped/retries |

All ten prior scenarios remain, including durable response/reopen, original-ID retry after lost ACK, pending/failure/disconnect, keyboard/clipboard/4k boundary, composition guards, both sizes/themes, client geometry, focus, reading position and process cleanup. The theme/size scenario additionally verifies exactly one real Conversation context. Existing assertions were not weakened.

Hosted full job/log/artifact links are recorded in PR #16 after the new head's CI completes. CI runs actual Electron under Xvfb, with reports, screenshots and traces uploaded by the existing workflow. Current CI status must be read from that head, not inferred from the old PR run.

Physical OS IME, screen readers, Windows, packaging/signing and long-list performance remain unverified. No performance or model-quality improvement is claimed. One quick owner review is requested; no further aesthetic iteration is scheduled before Agent functionality.
