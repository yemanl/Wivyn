# Issue #113: exact routine allowance text

The existing routine editor retains all three strings in its routine-owned window
session. Confirmed modification, pending revision and the delivered expired-first-
review copy use the same state and controls. Opening another editor initializes
from that definition; polling, discovery and supported panel remount do not
reinitialize a draft. Full Renderer/app loss retains the existing window-only limit.

`RoutineEditor` uses text inputs with numeric input hints, unique explicit labels,
associated guidance/errors and `aria-invalid`. Errors announce decimal representation
and unchanged ranges, and clear on valid correction. Ordinary keyboard editing and
composition guards remain. Validation does not move focus. Existing explicit
review/cancel/confirmation focus retains its one-use ownership and panel reveal.

The editor and production repair controller independently reuse the existing pure
manual allowance validator: trim for validation, require decimal digits before
conversion, then require safe integers within 1–32 requests, 0–128 tools and
1000–3600000 milliseconds. Raw whitespace/leading zeros remain visible; blank,
signed, fractional, exponent, nonfinite and alternate-base strings cannot fall
back to the saved numeric budget. Zero tools and exact 1001/123457 ms are supported.
Only successful Review copies the validated numeric definition into a fresh frozen
proposal operation. The original source/routine/revision, exact authoritative
preview checks, separate confirmation and immutable original-operation retry remain.

## Reproduction and regression boundary

The initial Coding snapshot supplied no prior Review or failed Electron file.
Before changing production code, the first two tests in
[allowance.test.ts](../../../apps/renderer/src/features/routines/allowance.test.ts)
ran against the original editor/controller. Both failed: clearing tools emitted a
numeric definition containing zero, and a session with raw
`1.0000000000000001` remained reviewable using its prior valid numeric budget.
The same regressions pass after the correction. This was a real React-handler/
controller execution, not an executed Electron reproduction.

## Acceptance evidence map

| Criterion | Implementation and default-discovered evidence | Remaining host proof |
| --- | --- | --- |
| A1 | `RepairDraft.fields`, controlled RoutineEditor and ProactivePanel wiring cover all three entry points. Static tests check unique labels, units, digit/range errors, zero tools and correction. New `routine-allowance.spec.ts` covers confirmed/pending UI; existing `routine-expired.spec.ts` now edits invalid and corrected allowance in the delivered copied-definition flow. | Actual isolated Electron, including announced errors and keyboard behavior: pending_host/unrun. |
| A2 | Ten allowance regressions execute production controller/form handlers and cover every field's bounds, immediately outside values, whitespace, fractions, precision loss, exponent underflow, signed/nonfinite/alternate-base values and unsafe integers. Zero proposal calls and unchanged raw input are required. Native tests also compare pending proposal storage before/after invalid direct review. | Actual Electron mouse/Enter/requestSubmit guards and visible correction: pending_host/unrun. |
| A3 | Fresh review freezes the validated full definition and UUID under the original binding. Allowance tests cover definite/unknown failure, later edits, remount and exact original retry; existing repair/expiry suites retain identity, digest, authority, revision and expiry guards. Native tests verify no routine/task change before separate confirmation. | Extended held-port repair races and genuine confirmation/cancellation journeys: pending_host/unrun. |
| A4 | Four new `routine raw` cases in `proactive-integration.test.ts` connect production review to genuine Harness/SQLite proposals, confirmation, occurrences and guarded execution. Actual physical sends/implementations stop at 1 request, zero tools or 1 tool; deadline case reserves native work with recovery held, crosses its original 1001 ms deadline and reopens configured with zero sends. All retain accounting/deadline through keyless reopen and later allowance changes. Existing native repair now enters distinct chosen text, executes a workspace read, changes later allowance, and retains exact committed results and earlier tasks. Expired recovery also enters distinct limits. | Complete Electron/Engine quit/reopen for new confirmed-result and pending-zero-tool journeys: pending_host/unrun. |
| A5 | Raw fields survive capability refresh, reordered replies, content changes, disconnect and supported remount. Replacement gets its own definition. Existing mutation/session tokens protect replacement drafts and unknown operations. Extended mounted tests retain original frozen allowance through retry and newer invalid text through late settlement. New native UI specs author compact 760×560/900×700 light/dark, forced-color/reduced-motion correction/cancel/review with visible focus and ordinary draft preservation. | Actual mounted execution and complete compatibility suite for capability repair, expiry recovery, routine navigation, chat and manual admissions: pending_host/unrun. |
| A6 | All new unit/integration tests use existing default-discovered paths; Desktop specs use unchanged shared fixtures. Current offline results and hashes are recorded below and in the command record. | Fresh frozen preparation, final exact-head/diff-bound full verification, COMPLETE OrbStack/Linux/Xvfb Electron suite and fresh independent Review: pending_host/unrun. |

## Executed checks

The task snapshot provides Node 22.22.3, pnpm 10.6.0 and preinstalled frozen offline
dependencies. No install/network operation, Docker or Electron execution occurred.

- Initial detecting regressions: 0 passed / 2 failed before implementation.
- Corrected allowance tests: 10/10 passed.
- Focused genuine native tests (`routine repair narrows|routine raw|expired saved first review`): 6/6 passed.
- Affected suites: `pnpm exec tsx --conditions=development --test apps/renderer/src/features/routines/*.test.ts apps/renderer/src/features/tasks/manual-configuration.test.ts apps/engine/src/proactive-integration.test.ts` passed 211/211.
- Full workspace and Desktop-spec `pnpm typecheck` passed after authoring the Desktop tests.

Final broader command results are recorded in [offline-validation.json](offline-validation.json).
The extended embedded repair-race JSX must be bundled after the normal build:
an early standalone attempt could not resolve the not-yet-built contracts `dist`
export. This was build order, not mounted execution or a product defect.

## Related host tests and limits

Primary changed Desktop files are `routine-allowance.spec.ts`,
`routine-repair-races.spec.ts` and `routine-expired.spec.ts`. Existing
`routine-repair.spec.ts`, `routine-expired-races.spec.ts`, routine-run/navigation,
task-configuration and retained-admission suites remain compatibility coverage.
No prior failed Electron file was supplied for the initial implementation. Focused
host results are diagnostic only and cannot replace the mandatory COMPLETE suite.

Engine enforcement, contracts/ranges/defaults, durable formats, dependencies,
manifests, governance/security policy, `.github` and trusted fixture/runner inputs
are unchanged. Native tests use synthetic local providers and real Pi Durable;
they do not certify native OS accessibility/IME, power-loss, exactly-once effects,
provider billing or performance. No final acceptance or independent Review pass
is claimed by Coding readiness.

Final broader offline checks passed: **881 core/integration tests; 24 script tests,
one platform skip**, complete workspace/Desktop typecheck, build, smoke,
bundle-check and docs. The extended mounted repair JSX bundles successfully after
the normal contracts build; this does not execute DOM/Electron. The final specs
use forced pointer clicks on invalid `aria-disabled` Review controls to exercise
the production guard rather than waiting for Playwright to consider them enabled.
Actual native Electron and all final host/Review proof remain pending_host/unrun.
The command record captures final process outcomes, output hashes and source/test/
document input hashes without asserting a Git SHA unavailable in this snapshot.

## Supplied Electron failure: ordinary admission setup after Back

The host run at `bc01a9b9c8641731f3e676569c541c58e34a2a29` passed frozen
preparation and all offline gates (881 core/integration tests; 24 script passes,
one platform skip). Four complete Electron shards reported 47/48, 57/57, 53/53
and 51/51: **208/209 passed**. Both new allowance journeys, extended repair races
and both expired-review journeys passed. The complete run failed in the existing
`result-find.spec.ts` retained ordinary-admission journey: after Back and Enter,
its required `Admission unknown` alert never appeared. A transient saved-review
disconnection alert appeared in the supplied locator log. This is historical failed-
head evidence; it supersedes the initial snapshot's absence of Electron results,
without establishing acceptance or revised-source execution.

The shell's actual Back callback closes the panel and schedules launcher focus
in `requestAnimationFrame`. The failing journey typed immediately afterward.
A new default-discovered diagnostic executes that callback and the actual spec
setup with a controlled frame delivered between locator focus and Enter delivery.
Before the correction it fails with zero ordinary submissions: the pending focus
moves to the launcher and Enter reopens the panel. After the correction it passes.
This models a concrete ordering gap; unavailable host traces/screenshots prevent
claiming it is a definitive diagnosis of that specific Electron attempt.

The journey now observes the returned **Routines & inbox** launcher focus and panel
removal before typing. Its original `Admission unknown` assertion remains. Added
checks require exactly one journal input, the intended message/source conversation,
authoritative absent ordinary history with the exact retained payload and unchanged
provider count. The original journal-byte preservation through Result Find, separate
explicit same-request retry, complete process restart, exact committed request/answer,
original task result and total provider assertions remain intact. Product code,
fixtures, timeouts, retries, runner, dependencies and manifests do not change.

The detecting diagnostic and 18 related result-Find/Back/staging tests pass locally
(19 total). Final typecheck/test/docs process results and source hashes are recorded
separately in [admission-validation.json](admission-validation.json); the original
implementation command record remains historical. Related coverage includes
`result-find.spec.ts`, `result-staging.spec.ts`, `skill-inspection.spec.ts` and ordinary
conversation/admission recovery. The host first reruns the prior-failing
`tests/desktop/result-find.spec.ts`, then the COMPLETE same-head isolated suite and
fresh independent Review. Corrected actual Electron, fresh preparation and final
exact-head/diff-bound validation remain **pending_host/unrun** in Coding.

Final correction-local checks returned direct process status 0 for complete
workspace/Desktop typecheck, **882 core/integration tests; 24 script passes / one
platform skip**, and docs (**106 Markdown files / 804 local links**). This phase
changes tests/docs only, so it does not rerun unaffected product builds/smoke/bundle
checks; supplied successful checks for the historical head remain separate evidence.
No corrected Electron or independent-Review pass is claimed.
