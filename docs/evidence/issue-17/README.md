# Issue #17 — Reading Workbench refinement evidence

**Second iteration on the same Draft PR #16 / `feat/15-desktop-workspace`. Owner visual and code review pending; no merge or final design approval.** The [first iteration](../issue-15/README.md) remains intact at baseline `b78b431`. See the updated [design rationale](../../DESIGN-PREVIEW.md).

## Actual-window verification

`pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test` (9 TypeScript + 3 lifecycle), `pnpm smoke`, `pnpm build`, `pnpm bundle-check` and `node scripts/check-docs.mjs` pass locally. `pnpm e2e:desktop`: **10 passed; 0 failed, skipped or retried**. All nine existing scenarios remain, including actual Harness/SQLite answer, full restart, exact request-ID retries, interrupted work, safe failures and renderer isolation. No bridge, Engine, persistence or dependency changes.

Local environment: macOS ARM64, Node 22.22.3, pnpm 10.6.0; Electron 44.7.2 / embedded Node 24.21.0 / Playwright 1.64.1 / Pi Durable, Pi AI and Chord 1.2.0. Tests use `_electron.launch` / `firstWindow`, nativeTheme and real BrowserWindow resizing. An isolated offline deterministic HTTP provider feeds actual Pi Durable and temporary SQLite. All screenshot content is public synthetic text; no developer env, private transcript, SQLite or pending journal is included.

### Rendered geometry

[Raw measured geometry](geometry.json) comes from `getBoundingClientRect` and `innerHeight` inside actual Electron, in both themes and empty/answered states. Sizes below are BrowserWindow outer dimensions; macOS native frame takes 32px. Ratios use client height, not outer size or screenshot pixels (Retina captures use 2× pixel density).

| Outer window | Client height | History viewport | History / client | Complete footer | Footer / client | Initial textarea |
| --- | --- | --- | --- | --- | --- | --- |
| 900×700 | 668px | 452.5px | 67.7% | 167.5px | 25.1% | 53px |
| 760×560 | 528px | 320.5px | 60.7% | 163.5px | 31.0% | 53px |

Both meet history ≥58% and complete footer ≤32%. These targets describe the initial ready state, not a guarantee of the same proportions while long input expands or a multiline error is present. Status/error content is not hidden to obtain them. Long drafts grow to 18% of client height (bounded 53–126px), then scroll inside the textarea. Send and status remain entirely in view. Native CSS content sizing also contracts after clearing.

The new test checks one neutral 2px form outline, unchanged divider border and no textarea outline; keyboard tab still reaches Send. Existing forced-color testing retains a 2px Highlight outline. Real clipboard paste preserves newlines and stops at 4,000 characters, including further key input. Existing Enter, Shift+Enter, composition and 229 checks remain. The reading test now preserves a nonzero 120px older-history scroll position during composer expansion and new durable answers. Info is opened by keyboard and checks the real ID plus both privacy sentences.

Hosted CI job, report and trace artifact URLs are recorded in [Draft PR #16](https://github.com/Yeman-sker/Wivyn/pull/16). CI uses real Electron under Xvfb; local results alone do not certify hosted results. Reports/traces live in `test-results/` and `playwright-report/`, uploaded as `electron-desktop-e2e` with seven-day retention. The committed gallery below remains after artifact expiry.

## Before / after

Same public question and provider response, same themes and outer window sizes. Left is the retained first-iteration capture, right is this iteration with focused editor. The conversation is still the same continuous reading workbench; the changes are less redundant chrome, shorter default input and a single neutral focus outline. Screenshot content is not retouched.

### 900×700 — light

| Before (`b78b431`) | After (Issue #17) |
| --- | --- |
| ![Before light 900](../issue-15/answered-light-900.png) | ![After light 900](refined-answered-light-900-focused.png) |

### 900×700 — dark

| Before (`b78b431`) | After (Issue #17) |
| --- | --- |
| ![Before dark 900](../issue-15/answered-dark-900.png) | ![After dark 900](refined-answered-dark-900-focused.png) |

### 760×560 — light

| Before (`b78b431`) | After (Issue #17) |
| --- | --- |
| ![Before light 760](../issue-15/answered-light-760.png) | ![After light 760](refined-answered-light-760-focused.png) |

### 760×560 — dark

| Before (`b78b431`) | After (Issue #17) |
| --- | --- |
| ![Before dark 760](../issue-15/answered-dark-760.png) | ![After dark 760](refined-answered-dark-760-focused.png) |

## Focus / unfocused and empty / answered matrix

All 16 captures below are actual Electron client areas, excluding the OS-owned titlebar. Unfocused captures blur the history region after moving focus out of the editor. Production keeps keyboard-first autofocus.

| State / theme / outer size | Focused editor | Unfocused editor |
| --- | --- | --- |
| empty / light / 900×700 | [Capture](refined-empty-light-900-focused.png) | [Capture](refined-empty-light-900-unfocused.png) |
| empty / dark / 900×700 | [Capture](refined-empty-dark-900-focused.png) | [Capture](refined-empty-dark-900-unfocused.png) |
| empty / light / 760×560 | [Capture](refined-empty-light-760-focused.png) | [Capture](refined-empty-light-760-unfocused.png) |
| empty / dark / 760×560 | [Capture](refined-empty-dark-760-focused.png) | [Capture](refined-empty-dark-760-unfocused.png) |
| answered / light / 900×700 | [Capture](refined-answered-light-900-focused.png) | [Capture](refined-answered-light-900-unfocused.png) |
| answered / dark / 900×700 | [Capture](refined-answered-dark-900-focused.png) | [Capture](refined-answered-dark-900-unfocused.png) |
| answered / light / 760×560 | [Capture](refined-answered-light-760-focused.png) | [Capture](refined-answered-light-760-unfocused.png) |
| answered / dark / 760×560 | [Capture](refined-answered-dark-760-focused.png) | [Capture](refined-answered-dark-760-unfocused.png) |

## Long draft, older reading, privacy and high contrast

| Compact light long draft | Compact dark long draft |
| --- | --- |
| ![Long draft light](refined-long-draft-light-760.png) | ![Long draft dark](refined-long-draft-dark-760.png) |

| Reading older history with expanded draft | Local storage / provider disclosure |
| --- | --- |
| ![Older history](refined-history-expanded-light-760.png) | ![Info](refined-info-dark-760.png) |

![Forced colors keyboard focus](forced-colors-focus.png)

## Tradeoffs and limits

A long draft intentionally takes some space back from the transcript; the cap leaves history readable and actions visible. The slightly larger 12px secondary text helps native-scale legibility. The neutral focus cue is still explicit when autofocus opens the app. CSS `field-sizing` depends on the pinned Chromium; an older browser diagnostic is not a supported desktop runtime. No new UI feature or alternate renderer was introduced.

Synthetic composition/229 events do not prove physical macOS Pinyin candidate popup/commit. VoiceOver, native OS accessibility certification, Windows certification, 1k/10k benchmarks, installers/ASAR/signing remain unverified. Forced colors/reduced motion are Chromium media emulation. No speed or model-quality claim. Ordinary unsent drafts remain window-local; ambiguous submissions retain the existing private journal and same-ID recovery. No automatic Engine restart or crash-lock reclamation.

**Stop at Draft PR #16 for owner visual and code review.**
