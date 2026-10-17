# Issue #85: Find within the selected committed task result

This source adds one shared `ResultAnswer` renderer to Tasks (`TaskResultView`,
including Skills & actions) and the exactly bound Inbox result body. It searches
only the already loaded, validated `TaskResult.answer`. Search has no bridge,
provider, storage, task, approval, Inbox-decision or chat-admission port.

Literal non-overlapping matching folds English A–Z only, retains UTF-16 offsets,
and accepts up to 200 UTF-16 units without trimming whitespace. A labelled
multiline query, polite occurrence count, wrapped navigation and inert React
`mark` highlights operate inside a labelled keyboard-scrollable answer region.
Explicit query/navigation actions scroll only that region. Close/Escape clears
Find and focuses the launcher with `preventScroll`; composition/229 guards protect
query and button keyboard paths. No global shortcut is installed.

The public result ID keys the Find lifetime before DOM commit. The same result
survives ordinary parent rerenders/history polls; replacement or unmount starts
closed. A selected-result reader clears content before awaits and fences stale
success/failure replies. Inbox separately fences saved-item lookup before result
lookup and verifies result/task/conversation IDs, including absent task bindings.
Loading/unavailable states cannot display a previous answer or invent a blank
report. A validated loaded answer stays available after disconnection. The
proactive panel uses the existing conversation connection observation for its
visible warning; TaskWorkspace retains its existing failed-history-read warning.

## Acceptance map

| Criterion | Source and regression coverage | Evidence available here |
| --- | --- | --- |
| A1: shared Tasks/Inbox Find, answer only | `ResultAnswer`, `TaskHistory`, `Inbox`; answer-only matcher/static tests; first two native journeys | Pure matcher passed; supplied React run failed before correction; corrected React/Electron execution unavailable |
| A2: literal/offset-safe text and query bounds | `result-find.test.ts`: English-only folding, Chinese, emoji, punctuation, HTML-like text, whitespace/newlines, non-overlap and UTF-16 bounds | 2 matcher tests passed through Node type stripping |
| A3: wrapped navigation and inner scrolling, inert selectable text | `ResultAnswer`; native report journey checks every occurrence/offset, wrapping, viewport intersection, exact text and inert selection | Electron journey added, not executed |
| A4: focus, composition, labels/media/compact geometry | `useId`, local keyboard guards, scoped styles; native controls journey in both sizes/light/dark/forced-colors/reduced-motion | Supplied React run failed before correction; corrected component/Electron execution unavailable |
| A5: replacement/unmount reset, stale fences, stable rerenders | Keyed `ResultAnswer`; `result-lookup.test.ts`, `result-selection.test.ts`; DOM first-frame replacement observer and repeated reader/focus samples in Electron | 6 asynchronous lookup/selection tests passed; mounted checks unexecuted |
| A6: no search effects and preserved ordinary state | Port-free shared component; native comparisons of report, chat, metadata, read/hidden state, provider count and journal; draft/transcript Find/filter/pin preservation; explicit reference stays separate | Source reviewed; native assertions added, unexecuted |
| A7: native restart/keyless/disconnect | Complete fixture stop/relaunch checks exact result/task/answer; real Engine SIGTERM in Inbox and Skills & actions; retained loaded search | Added with unchanged real Electron fixture; unexecuted |
| A8: committed-only and binding/error failures | Reader/Inbox reject every mismatched public binding; static loading/unavailable tests; genuine held Activity then committed result and separate failed task journey | Pure failure/binding tests passed; supplied React run failed before correction; corrected React/native checks unexecuted |
| A9: focused regressions, actual Electron and exact-head gates/review | Default-discovered tasks/inbox `*.test.ts`, six `result-find.spec.ts` journeys, this record and module docs | Local partial checks only; supplied suite failed with 5 React errors; no acceptance pass claimed |

## Executed commands and limitations

Environment: isolated Linux task snapshot, Node **22.22.3**, no network,
`node_modules`, pnpm, TypeScript executable, Electron or Docker. No dependency
installation, desktop launch or external GitHub operation was attempted.

The pure TypeScript tests use only Node and type-only contract imports. To run
those exact test bodies without dependencies, Node's experimental
`stripTypeScriptTypes` wrote temporary JavaScript copies under `/tmp/result-check/`,
retaining `tasks/` and `inbox/` directories and normalizing the extensionless
`../tasks/result-lookup` import to `.js`. These temporary copies are not product
or repository changes. The executed commands were:

```sh
node /tmp/run-result-tests.mjs
node --test /tmp/result-check/tasks/*.test.js /tmp/result-check/inbox/*.test.js
node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs
node --check /tmp/result-check/tasks/result-find.js
node --check /tmp/result-check/tasks/result-lookup.js
node --check /tmp/result-check/inbox/result-selection.js
node scripts/check-docs.mjs
```

The 8 new pure tests and 5 existing matcher tests passed. An initial matcher test
mistakenly expected eight literal spaces in a seven-space fixture; the corrected
expectation passed on rerun. The same Node parser accepted the new desktop spec's
TypeScript syntax; its synthetic report/query count table was also checked against
the production pure matcher without importing Playwright or launching Electron. Type stripping/syntax checks are **not TypeScript typecheck,
JSX validation, React mounting or desktop acceptance**. The static React suites
were not executable here.

The controller must supply frozen dependency installation, documentation,
typecheck, all core/integration/script tests, smoke, build, bundle-check, the
**complete** existing isolated Electron suite and fresh independent review for
the exact source identity. No complete passing verification output/artifact was available in this phase.
The unchanged fixture will retain synthetic screenshots, traces and results for
all six new native journeys; this record claims no generated desktop artifacts.
There is no native macOS IME/screen-reader, Windows, large-history performance,
new persistence, transport or model-quality claim.

## Supplied validation and JSX runtime correction

Controller validation at `71b1978240d0ba17fcd3e2e88ddfc502798110c7`
installed frozen dependencies and reached the core/integration test suite. The
supplied summary reports **473 tests: 468 passed, 5 failed**. The reported failures
come from rendering `ResultAnswer` with `React is not defined`, including its own
static rendering and the connected Tasks/Inbox rendering paths. This is a product
module import defect; the Docker wrapper's exit code does not indicate a sandbox
or dependency-installation failure.

`ResultAnswer.tsx` now explicitly imports the React runtime alongside its hooks,
matching neighboring JSX modules and supporting the root `tsx` test invocation's
classic JSX calls as well as the renderer's automatic JSX build. The existing
`ResultAnswer.test.ts`, `TaskHistory.test.ts` and `Inbox.test.ts` rendering
regressions exercise the affected paths without weakening assertions or changing
compiler/test configuration. The shared result feature and all six native desktop
journeys remain in place.

This coding snapshot still has no installed dependencies or pnpm, so the corrected
React suites cannot run here. On the corrected snapshot, the 8 pure
matcher/lookup/selection tests and 5 existing transcript/title matcher tests passed
again; the documentation checker passed with 93 Markdown files and 543 local
links. Those results do not establish that the five rendering failures are cleared. No passing full-suite or Electron result is inferred from the supplied
failed run.
