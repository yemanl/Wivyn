# Desktop E2E verification

**Status:** Electron foundation merged via PR #14; temporary shell via PR #16; read-only tools/private-IPC regression via PR #20. Merged PR #22 retains eleven earlier scenarios and adds ten multi-conversation scenarios; Issue #27 adds six memory scenarios (twenty-seven total). See [current evidence](evidence/issue-21/README.md); historical [Issue #13](evidence/issue-13/README.md), [Issue #18](evidence/issue-18/README.md) and [Issue #19](evidence/issue-19/README.md) evidence is retained. Windows, release packaging, native IME and screen-reader certification remain separate gates.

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

## Issue #21 multi-conversation scenarios

`tests/desktop/conversations.spec.ts` initially added five actual-Electron scenarios: held A while B works with independent drafts, rename/archive/restore and full restart; lost A ACK while B submits; two absent admissions plus graceful Engine disconnect, navigation and same-ID retries after restart; a real pre-change SQLite/single-journal upgrade including keyless history; and tools in a newly created authorized conversation with no root transcript leakage. All original eleven scenarios remain. Bridge allowlist expectations explicitly include the new narrow management/selection methods; unknown IDs and malformed updates reject. Main selection is stored separately, so a read of another conversation never changes the selected UUID.

Synthetic screenshots/traces and exact local/hosted results are recorded in [Issue #21 evidence](evidence/issue-21/README.md). The same offline suite runs on hosted Linux via Xvfb. No browser-only substitute or external provider key is used.


## PR #22 review regressions

Five additional real Electron scenarios use the unchanged native Harness/SQLite and offline provider:

- Precreate A/B, drop A's ACK, select/load/send B and observe its committed answer while A's actual `submitMessage` promise remains unresolved. Assert persisted selection and exact A journal input, then restart and verify one committed turn per conversation and two total model calls.
- Seed 64 valid pending inputs for 64 real native conversations, select a 65th, reject through both UI and bridge without worker admission, verify an editable unsent draft and truthful warning, compare journal bytes unchanged, restart and inspect all 64 original inputs, then retry one original at capacity and verify its identity/answer and 63 untouched entries.
- Corrupt only selection preferences, read actual legacy committed history, visibly warn, navigate/create in-memory, preserve the corrupt bytes and deterministically fall back again on restart.
- Submit A/B concurrently with pre-admission faults; verify both normalized inputs, reject same-conversation replacement, restart and concurrently retry both original identities without duplicate turns or cross-history leakage.
- Force an actual temporary-file write failure after retaining A; B remains an uncertain failure rather than a definite-capacity rejection, committed journal bytes remain unchanged, main fails journal access closed, and keyless restart recovers A from disk.

No existing assertions are weakened; retries remain zero. Filesystem fault coverage does not simulate kernel/power loss or prove fsync durability.


## P1-002D integrated memory scenarios

`tests/desktop/memory.spec.ts` adds six actual-Electron scenarios using the same real utilityProcess, Pi Durable 1.2.0 Harness/ToolTasks and SQLite. The offline provider emits genuine memory function calls; it derives the final answer from the native tool result rather than returning a hard-coded memory answer. The lifecycle scenario saves a project decision through the UI in A, recalls it in independent B, checks provider messages for absence of A's transcript and absence of memory before retrieval, and inspects terminal native `pi.tool` tasks after shutdown. It fully restarts, reads in another conversation, edits/rechecks revision and future recall, confirms deletion, tests both search/read absence, restarts keyless and verifies sticky HTTP rejection.

Additional scenarios cover keyless global Chinese/HTML-like text and verified B provenance after mounted selection switching; concurrent stale revision and retained draft/latest recovery; focus/Escape/composition guards, forced colors/reduced motion and 760×560 / 900×700; lost memory ACK and definitely unexecuted-but-ambiguous writes with original-request retry; and management while a model request/admission ACK is held with authorized workspace tools. Fault controls compile only into the separate E2E host. A sixth scenario verifies that opening/returning from memory preserves the existing transcript reading position and unsent draft. Existing 21 desktop scenarios are retained.

Default `pnpm test` now includes nested store, native extension, renderer component/model suites as well as existing Engine/contracts/lifecycle suites. Dedicated Engine tests reject HTTP before pending memory-bearing work resumes, after deletion/restart, for stale supplied-Agent state and for memory gained after listener startup; corrupt state and fabricated provenance fail closed. Existing native replay/provider-failure/workspace-denial coverage remains. Exact results and hosted CI links are in [integration evidence](evidence/issue-27/README.md). Native OS IME/screen-reader/Windows and forensic deletion remain unclaimed.


## P1-003D automatic-memory scenarios

`tests/desktop/automatic-memory.spec.ts` adds three actual Electron cases to the existing 27. The offline provider distinguishes real extraction requests from chat/tool requests; it can hold only extraction while normal chat finishes. Tests use no manual Save to create the first automatic record. They inspect private committed records and read-only native SQLite task records, with observable polling and zero test retries:

- Exact frozen Wivyn project statement -> visible completed native answer while extraction is held -> release -> automatic source/hash/authority -> independent B native memory ToolTask recall without copied A input -> full app restart -> repeat dedupe -> UI user edit changing scope/category -> original identity protection -> UI deletion -> restart, empty native recall and suppressed replay.
- OFF during held extraction -> no resulting write -> disabled-period completed turn -> keyless restart -> persisted OFF -> ON -> no old processing -> future turn learns.
- English then Chinese explicit completed corrections of a global decision -> same ID and increasing revisions/latest evidence -> hypothetical skipped -> UI edit locks authority -> further automatic correction cannot overwrite -> UI delete and explicit manual re-add.

All original workspace/security/journal/recovery/keyboard/layout assertions remain. The bridge allowlist expectation now explicitly includes only the additional automaticMemory object. Provider disclosure assertions and native read-tool record expectations evolve to the canonical v2 authority/source projection rather than retaining obsolete manual-only copy.

Default `pnpm test` additionally runs connected `automatic-integration.test.ts`: real background first-write vs HTTP snapshot/admission races and sticky deletion/reopen; HTTP/legacy provenance; concurrent completions/dedupe; bilingual correction and manual re-add; provider-dispatch recovery; committed-before-scheduling recovery; invalid evidence; HTTP mode; and 37 real inputs sharing answers across a 32-match request page and 32-task capacity pause. Existing A/B/C tests retain phase/checkpoint/final-commit rollback, timeout/attempt/corrupt-policy/capacity and suppression coverage. Full-phase crash checkpoints are primarily tested at B's injected transactional port; do not mistake those tests for repeated full Electron crash injection at every instruction boundary.

Local and hosted command results, screenshots/traces and exact scope are recorded in [P1-003D evidence](evidence/p1-003d/README.md). CI retains `xvfb-run -a pnpm e2e:desktop`; no browser-only replacement or real provider credentials.
