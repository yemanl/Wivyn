# Issue #75: selected saved conversation Find

Implementation and regression scenarios are present. The controller's supplied
review for revision `377b08e0f3af438a78b93b34a9ce44f1e560b469` reports **56 passed,
3 failed** in the complete isolated Electron suite (11.8 minutes). Three Find
scenarios failed at test setup/comparison assertions; the keyboard/media,
retained-admission/failure, and tool/hidden-task scenarios passed. The corrected
source below still requires a fresh complete controller run. The task snapshot
has Node 22.22.3 but no pnpm, node_modules, Docker CLI, network or dependency access.

The implementation retains Engine SQLite → Pi Durable → validated private snapshot
→ React as the sole history path. `Transcript` filters snapshots by selected UUID;
`transcript-find.ts` searches saved user text and only `answered` answers. Query,
ordered occurrence identities and reading state stay in renderer memory. Find
imports no bridge/client or storage code. Its updates leave the existing Activity
attachment keyed by conversation, with unchanged effect dependencies. Consequently
Find adds no IPC or model operation; ordinary polling continues independently.

The [matcher regressions](../../../apps/renderer/src/transcript-find.test.mjs) use
synthetic projection-shaped data solely for pure matching checks. The six
[Desktop scenarios](../../../tests/desktop/find.spec.ts) use the unchanged shared
fixture: real `_electron.launch`, actual utilityProcess, Pi Durable/SQLite and
real submissions to the deterministic loopback provider. They do not replace
`window.wivyn`, inject snapshots or substitute browser pages.

| Acceptance | Observable assertions and connected source | Evidence state |
| --- | --- | --- |
| A1 | Saved literal scenario opens the labelled launcher and asserts query focus. Keyboard/media scenario uses Ctrl/Cmd+F and checks hidden transcript cannot open Find from any of the three panels. `main.tsx` supplies explicit conversation visibility. | Desktop execution pending |
| A2 | Three local matcher tests cover literal English case, Chinese, emoji/source offsets, punctuation/brackets/HTML-like strings, whitespace, non-overlap, boundaries, missing/wrong snapshots and 200/201 limits. Saved literal scenario checks per-message text unchanged and exact mounted counts; keyboard scenario checks empty/no-match and native input limit. | Matcher 3/3 passed; Desktop pending |
| A3 | Literal scenario walks all 20 actual occurrences in transcript order, alternates Next/Enter, wraps in both directions, and verifies active ID/count. Every target must fit inside both the window and history scroller. Unchanged durable snapshot fields, retained input and provider count prove no submission. | Desktop execution pending |
| A4 | Keyboard scenario exercises Escape/Close focus, compositionstart/end, isComposing and 229, draft preservation, both 900×700/760×560 windows, forced colors, reduced motion, outline and fully visible controls. | Desktop execution pending; native OS IME/screen-reader certification excluded |
| A5 | Literal scenario verifies inert selectable HTML-like text. A/B scenario excludes draft, provisional Activity and pending status. Retained/failure scenario checks unadmitted input and failure labels. Tool/hidden-task scenario executes a real read ToolTask and completed hidden task, then proves their internals/instructions/results do not match in ordinary history. | Desktop execution pending |
| A6 | A/B scenario observes query/highlight counts in the first DOM commit with a changed selected sidebar entry, distinct saved results, fresh search on return and both independent drafts. Retained-admission scenario compares actual journal bytes before/after search and leaves its original draft/identity intact. | Desktop execution pending |
| A7 | Literal scenario samples selected ID and scrollTop across multiple polling intervals. A/B scenario commits a held native answer, updates count from 1 to 2 and preserves old active ID, focus and scrollTop. Keyboard scenario checks clearing/closing keeps scrollTop, Latest returns to bottom, and a later real answer follows normally. | Desktop execution pending |
| A8 | Restart scenario fully stops Electron/Engine using fixture PID/lock cleanup assertions, relaunches keyless, compares saved occurrence IDs and navigates after graceful Engine SIGTERM. Both keyless reopens compare all durable snapshot fields and retained input unchanged, with not-configured status asserted separately. Literal scenario compares the same saved projection and provider counts before/after Find. | Desktop execution pending; no extra Find bridge call also follows directly from connected source |
| A9 | STATUS, renderer README and this acceptance map are updated. Existing harness/discovery remains unchanged. Required controller commands and synthetic artifact destinations appear below. | Mandatory gates blocked locally |

Local command output is retained in [local-checks.txt](local-checks.txt). Checks
actually available here are the three matcher tests, syntax checks of the helper
and Desktop spec, and `node scripts/check-docs.mjs`. Syntax checks are not
TypeScript typechecking and matcher tests are not mounted Electron verification.
Every pnpm gate attempted inside this task container failed to start with `ENOENT` (pnpm absent); none ran here. Historical controller results are recorded separately below.


## Rework of the controller's three failures

The [supplied controller failure excerpt](controller-review-377b08e.txt) records
actual prior results and synthetic screenshot/trace attachment paths. Those
binary artifacts and the full report are not available inside this task snapshot.
The supplied review also explicitly reports 451 passing core tests, 19 passing
script tests with one skipped, API smoke success, a completed build and successful
bundle checks. These are prior-revision results, not validation of this rework.

1. The literal-history test waited for `.last()` to contain an answer shared by
   both turns. The previous turn could satisfy that check before the second turn
   rendered, leaving a two-paragraph baseline against a later four-paragraph
   transcript. It now waits for each exact turn index/count, exact user text and
   committed answer, and cleared admitted draft before capturing the baseline.
   The four-paragraph source baseline is itself checked against the complete
   expected text. All exact source, count and viewport assertions remain.
2. New conversation creation awaits the real Engine response before selecting B.
   A completed click therefore does not prove the selected conversation changed.
   A DOM-only MutationObserver is installed before the real Playwright click and
   captures the first commit with a different `aria-current` sidebar entry. It
   asserts zero query fields and zero match targets in that commit, including for
   cached A/B switches. This preserves the immediate-reset assertion without
   waiting for Find to disappear or intercepting/delaying any bridge response.
3. Full snapshot equality included explicitly non-durable `progress`, whose
   observation time changes on reads and whose readiness changes on keyless
   startup. Both Find/no-write and restart comparisons now omit only `progress`;
   schema version, conversation UUID, ordered request UUIDs/messages, durable
   flags, full outcomes/answers and retained pending input must still match
   exactly. Both keyless reopens separately assert **Model not configured**.

All fixes are confined to the feature spec and its documentation. Production
code, test retry policy and harness remain unchanged; exact source preservation,
immediate reset, durable identity and viewport assertions remain required. The
reworked spec passes the available syntax check; matcher tests and documentation
validation are recorded in [rework-local-checks.txt](rework-local-checks.txt).
The complete isolated suite must pass on the new source before A9 can pass.

Controller verification against the exact reviewed source is still required:

```sh
node --test apps/renderer/src/transcript-find.test.mjs
pnpm typecheck
pnpm test
pnpm smoke
pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
pnpm e2e:isolated
```

The existing runner will retain run-specific synthetic artifacts under
`e2e-artifacts/run-<unique>/`: environment/result JSON, build/Electron logs,
`test-results/desktop-report.json`, screenshots, traces and
`playwright-report/desktop/index.html`. The new scenarios request named synthetic
screenshots including `find-literal-selected`, `find-before-answer-commit`,
`find-disconnected-keyless`, `find-forced-colors-900`, `find-forced-colors-760` and
`find-excludes-tools-hidden-tasks`; the unchanged fixture also captures each
window/trace on shutdown. **No fresh artifacts have been generated in this task container.**
The supplied failure excerpt identifies prior synthetic attachments; the controller
must link its fresh run and complete results before A9 can pass. No native
macOS or browser-only run can substitute for this gate.

Selected-conversation full snapshots remain unpaginated. There is no index,
cross-conversation search, search persistence or new provider/storage capability,
and no large-history speed, native platform accessibility or release claim.
