# Issue #75: selected saved conversation Find

## Verified source and command results

**Tested SHA: `54647f81e291328ce1ae04ddc833cfb1f26062fa`.** The supplied
[independent review](controller-review-54647f8.txt) reports successful verification
and **59/59 isolated Electron tests passed in 11.8 minutes**, including all six
Find scenarios. It inspected the actual execution logs and the controller's
`LOOP-REVIEW.json` manifest binding the evidence and diff hash to that SHA. That
manifest and the full execution logs are not mounted in this task snapshot; the
linked review preserves the supplied evidence and its provenance.

| Command/check | Result reported for the tested SHA |
| --- | --- |
| `pnpm typecheck` | Passed |
| `pnpm test` | 451 core/integration tests passed; 19 script tests passed, one platform skip |
| `pnpm smoke` | Passed |
| `pnpm build` | Passed |
| `pnpm bundle-check` | Passed |
| `node scripts/check-docs.mjs` | Passed |
| `pnpm e2e:isolated` | Complete suite: 59 passed, zero failures; all six Find scenarios passed |
| Hosted CI | verify, docs and desktop-e2e checks SUCCESS in the supplied head snapshot |

Hosted evidence: [CI run 38992719711](https://github.com/Yeman-sker/Wivyn/actions/runs/38992719711),
[successful desktop-e2e job](https://github.com/Yeman-sker/Wivyn/actions/runs/38992719711/job/117278396791),
and the [run's artifact page](https://github.com/Yeman-sker/Wivyn/actions/runs/38992719711#artifacts)
for the existing `electron-desktop-e2e` upload. These links come from the supplied
review; this container has no network access for an independent refresh.

The controller manifest records the synthetic isolated-run artifact root as
`e2e-artifacts/run-CEDuC9/`. Use that run-specific directory for environment/result
JSON, build/Electron logs, `test-results/desktop-report.json`, screenshots/traces
and `playwright-report/desktop/index.html` in the existing runner layout. The
binary artifacts are in owner-local controller storage and were not mounted here;
this documentation correction does not claim a fresh Electron execution or
inspection of those binaries.

Runtime and regression-test source are unchanged by this documentation correction.
Its task-local matcher and documentation checks are recorded separately in
[documentation-checks.txt](documentation-checks.txt); the tested SHA above remains
the identity of the full-suite evidence.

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
| A1 | Saved literal scenario opens the labelled launcher and asserts query focus. Keyboard/media scenario uses Ctrl/Cmd+F and checks hidden transcript cannot open Find from any of the three panels. `main.tsx` supplies explicit conversation visibility. | PASS at tested SHA (supplied controller evidence) |
| A2 | Three local matcher tests cover literal English case, Chinese, emoji/source offsets, punctuation/brackets/HTML-like strings, whitespace, non-overlap, boundaries, missing/wrong snapshots and 200/201 limits. Saved literal scenario checks per-message text unchanged and exact mounted counts; keyboard scenario checks empty/no-match and native input limit. | PASS: matcher 3/3 and mounted scenarios at tested SHA |
| A3 | Literal scenario walks all 20 actual occurrences in transcript order, alternates Next/Enter, wraps in both directions, and verifies active ID/count. Every target must fit inside both the window and history scroller. Unchanged durable snapshot fields, retained input and provider count prove no submission. | PASS at tested SHA (supplied controller evidence) |
| A4 | Keyboard scenario exercises Escape/Close focus, compositionstart/end, isComposing and 229, draft preservation, both 900×700/760×560 windows, forced colors, reduced motion, outline and fully visible controls. | PASS at tested SHA; native OS certification excluded |
| A5 | Literal scenario verifies inert selectable HTML-like text. A/B scenario excludes draft, provisional Activity and pending status. Retained/failure scenario checks unadmitted input and failure labels. Tool/hidden-task scenario executes a real read ToolTask and completed hidden task, then proves their internals/instructions/results do not match in ordinary history. | PASS at tested SHA (supplied controller evidence) |
| A6 | A/B scenario observes query/highlight counts in the first DOM commit with a changed selected sidebar entry, distinct saved results, fresh search on return and both independent drafts. Retained-admission scenario compares actual journal bytes before/after search and leaves its original draft/identity intact. | PASS at tested SHA (supplied controller evidence) |
| A7 | Literal scenario samples selected ID and scrollTop across multiple polling intervals. A/B scenario commits a held native answer, updates count from 1 to 2 and preserves old active ID, focus and scrollTop. Keyboard scenario checks clearing/closing keeps scrollTop, Latest returns to bottom, and a later real answer follows normally. | PASS at tested SHA (supplied controller evidence) |
| A8 | Restart scenario fully stops Electron/Engine using fixture PID/lock cleanup assertions, relaunches keyless, compares saved occurrence IDs and navigates after graceful Engine SIGTERM. Both keyless reopens compare all durable snapshot fields and retained input unchanged, with not-configured status asserted separately. Literal scenario compares the same saved projection and provider counts before/after Find. | PASS at tested SHA; bridge-call exclusion also checked in connected source |
| A9 | STATUS, renderer README and this acceptance map are updated. Existing harness/discovery remains unchanged. Required controller commands and synthetic artifact destinations appear below. | PASS at tested SHA: required commands and 59/59 Electron tests; documentation aligned here |

## Historical local checks and failed revision

The original task-local [checks](local-checks.txt) and
[rework checks](rework-local-checks.txt) cover matcher tests, syntax and docs only.
Their pnpm attempts failed to start because this isolated task container has no
pnpm, installed dependencies or Docker. Those historical local limitations are
separate from the successful controller and hosted results above. Syntax checks
are not TypeScript typechecking, and matcher tests are not mounted verification.

### Historical revision 377b08e: three corrected test failures

The [supplied controller failure excerpt](controller-review-377b08e.txt) records
**56 passed / 3 failed** at `377b08e0f3af438a78b93b34a9ce44f1e560b469`, with
synthetic screenshot/trace attachment paths. Those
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
The successful 59/59 run at the tested SHA above includes all corrected scenarios.

## Reproduction

The existing verification commands are:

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

The successful run and hosted CI links above supersede the earlier failed and
cancelled results. The historical cancelled hosted run is documented separately
under [Issue #77](../../STATUS.md#electron-ci-job-budget-issue-77); it is not counted
as passing evidence. No native macOS or browser-only run substitutes for the
isolated Electron gate.

Selected-conversation full snapshots remain unpaginated. There is no index,
cross-conversation search, search persistence or new provider/storage capability,
and no large-history speed, native platform accessibility or release claim.
