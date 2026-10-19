# Issue #101: configure a manual task before final confirmation

Implementation and authored regressions are ready for host validation. This page
records source coverage and local observations, not acceptance or a full-suite pass.
The initial assignment had no prior Review findings. Supplied validation first
identified a native assertion failure; the subsequent complete Electron run
reported four failures. Both records and the scoped corrections appear below.

## Delivered interaction

Both **Skills & actions** and **Routines & inbox → Tasks** use the same
`TaskWorkspace` and `ManualTaskConfiguration`. Initial successful discovery selects
all current capabilities once and visibly explains that initial choice. Native
checkboxes use public UUIDs, display UUID plus label (duplicate labels stay distinct),
and accept any subset, including none. Explicit **Refresh task capabilities**
preserves selections and leaves new grants unchecked. Removed/relabelled selected
choices remain visible as unavailable saved selections; the owner must deselect
those exact choices before reviewing current replacements. Clearing an unavailable
pair removes its row; a focused disappearing checkbox returns focus to Refresh
with `preventScroll`, without overriding deliberately moved focus. A failed read is
unavailable, never an authoritative empty list. No tool/permission mutation is
part of configuration.

Allowance fields preserve edit text, validate whole numbers and show associated
range errors: model requests 1–32 (default 8), tool executions 0–128 (default 16),
duration 1000–3600000 **milliseconds** (default 600000). Zero tools is valid.
Blank, nonfinite, fractional and out-of-range values never reach review, including
through direct controller calls and form submission. Nothing is rounded, clamped
or replaced with a default. Keyboard submission ignores composition/keyCode 229.

**Review task** copies normalized instructions, exact original conversation,
unique capability UUID/label pairs sorted lexically by UUID, all allowance values,
fresh task/request UUIDs and nullable retryOf. Copied arrays, entries, budget and
review object are frozen. Review is read-only; **Edit configuration** or **Cancel
review** leaves it explicitly before a new review obtains fresh identities.
Only **Confirm and create task** enters existing admission and Main custody.
Invalid configuration and cancellation allocate no native task or custody entry.
Ordinary in-window drafts/choices survive panel navigation; they are not persisted
across full restart. A separate continuation fixes original source/instructions and
retryOf, initializes a fresh allowance/current discovery, and can be cancelled
back to the ordinary draft. Its source comes from exact saved task lookup, not
selected chat/history membership. Origin-keyed mount, generation, continuation,
connection and lifetime fences discard obsolete discovery and task-detail replies.

Unknown confirmed admissions remain immutable in existing Main custody; editing,
replacement and another send stay guarded. Reconciliation, original retry, verified
admitted cleanup, definite preflight rejection and uncertainty retain the existing
controllers and private formats. Current Engine admission resolves exact UUID/label
pairs; permanent ordered digest comparison recognizes admitted work independently
of current discovery. Existing physical-send/tool gates and native counters/deadline
continue enforcing the chosen ceiling. No execution, accounting or permission
policy changed.

## Acceptance evidence map

This map identifies authored source coverage. Local execution and supplied host
results are distinguished below; all revised native/Electron checks and final
acceptance remain **pending_host/unrun**.

| Criterion | Implementation and regression coverage |
| --- | --- |
| A1: both entry points, subset, nondefault allowance, exact final review | Shared workspace/configuration; `ManualTaskConfiguration.test.ts` reproduces the formerly missing controls; `manual-configuration.test.ts` captures subset/nondefault review; `task-configuration.spec.ts` runs native selected-Web journeys from both entry points. |
| A2: empty authority and zero tools through native admission/restart | Controller empty-selection checks; `task-configuration.spec.ts` verifies native offered tools are empty, zero-tool refusal and accounting after complete restart; `proactive-integration.test.ts` counts actual selected-Web implementations at zero allowance. Empty confirmed custody also crosses full restart in `task-confirmations.spec.ts`. |
| A3: exact validation, boundaries, accessible errors | Pure controller tests cover each minimum/maximum and immediately outside, blanks/nonfinite/fractional text and direct activation. Static controls test associates error IDs and text; mounted native journey submits invalid fields with mouse/Enter, checks preserved text/focus and corrections. |
| A4: cancel/edit never admits; ordinary in-window drafts retained | Controller review copies/fresh identities; mounted cancellation/media journey checks no task/custody/provider calls. Existing cleanup/lifetime tests retain admitted-versus-unsaved decisions; explicit editing preserves valid fields/checkboxes. |
| A5: chosen real authority, no omitted tools/new-grant widening | Native configured workspace read returns actual file content; omitted Web refusal is verified by the native provider transcript, zero implementations and zero charged tool executions; later Web grant cannot enter old task. Native label-change/refusal and changed-review conflicts remain. Actual Electron selected-Web tasks omit workspace/Action tools; existing Action-approval/revocation suites remain unchanged. |
| A6: chosen physical request/tool exhaustion and absolute deadline persist | New connected configured-budget cases count real HTTP retry sends and native Web implementations, enforce zero/one tool allowance, compare complete accounting after reopen and retry. Empty keyless task expires without dispatch. Existing `tasks/dispatch.test.ts` and `tasks/lifecycle.test.ts` retain safe-replay, charge-before-effect, burned reservations, native deadline and rollback coverage. Electron tests compare chosen limits/counters/deadline after full quit/reopen. |
| A7: discovery ordering, duplicate labels, unavailable/removed/changed selections and stale replies | Pure controller races and saved-window-state checks; `task-configuration-races.spec.ts` mounts production workspace with held public discovery for late success/failure, origin, disconnect and remount; native later-grant checkbox journey preserves none. Unavailable-choice removal now checks the retired row and focus return; bounded size-test discovery retains stable UUIDs while real replacements still invalidate selections. Controlled-port mounted evidence is supplemental, not native authority evidence. |
| A8: separately configured saved attention continuation | `proactive.spec.ts` retains genuine archived/later-page cross-chat attention, stopped-proof/Action checks and capacity/evidence assertions; now configures empty selection plus 3/0/123456 limits, checks original instructions/source/link, cancels, reviews again and fully restarts after linked lost ACK. `task-workspace-races.spec.ts` preserves completed-row continuation coverage with the explicit configuration step. |
| A9: committed lost ACK and full restart preserve exact review | Existing mounted `task-confirmations.spec.ts` committed-ACK journey now chooses one of two capabilities plus 3/0/123457 limits, compares exact saved payload and authoritative accounting after full Engine/Electron restart, and cleans without resend. `task-confirmation-service.test.ts` crosses production config → real Main disk custody → private read-only comparison → full Engine/custody recreation with ordered two-choice nondefault payload and mismatch rejection. |
| A10: saved-before-forward and linked original recovery | Existing Skills full-restart journey now confirms empty selection and nondefault 3/0/123457 allowance. New linked saved-but-withheld full-restart journey retains Web-only 2/0/234567 review through current-policy refusal, read-only reconciliation and explicit original retry. Exact identities/file/one-task/provider-count checks remain. Existing recovery/lifetime/corruption/private-boundary tests retain uncertainty guards. |
| A11: mounted keyboard, media, focus and preservation | Native configuration journeys cover Space/Enter/Tab, field errors, composition/229, explicit edit/cancel/confirm, 760×560/900×700, light/dark, forced colors/reduced motion and wrapped exact review. Supplemental held-discovery workspace tests exercise asynchronous focus/state and focus return when a saved-choice checkbox is removed. Existing chat, Find/reader/filter/pins, result/attention/Action, Inbox/routines, lost-ACK/absence and isolation assertions remain part of complete host suite. |
| A12: default discovery and mandatory final evidence | New tests use existing `features/tasks/*.test.ts`, Engine root `*.test.ts` and `tests/desktop/*.spec.ts` discovery. Manifests/harness unchanged. Frozen install, full docs/typecheck/test/smoke/build/bundle-check, complete isolated Electron and fresh independent Review are pending_host/unrun; focused or historical passes do not establish acceptance. |

## Local checks and limits

Initial source inspection reproduced the configuration gap: both ordinary review and
`reviewRetry` copied `client.capabilities()` and `DEFAULT_EXECUTION_BUDGET`
without selection/allowance inputs. The new static production-workspace regression
asserts those missing inputs. Its initial local React execution was unavailable;
the supplied host run below subsequently passed the static Renderer tests.
The first attempted pure test invocation stopped at the absent `.js` module
resolution (Node alone does not resolve source `.js` specifiers to `.ts`); that is
not a behavioral test pass or evidence of the old runtime's failure. Pure checks
run against temporary copies with only local import suffixes rewritten to `.ts`.
No repository import/discovery/manifest changes are needed for normal `tsx` tests.

Exact locally executed results are recorded in STATUS after the final source
checks. Node syntax stripping is not TypeScript, JSX, native runtime or Electron
execution. This container has Node 22.22.3 but no pnpm, installed dependencies,
TypeScript, Electron or Docker. No dependency installation/network access or native
macOS fallback was attempted. There is no claimed performance, model-quality,
power-loss, exactly-once or native OS accessibility/IME result.

Affected host test files: renderer manual configuration, admission, confirmation,
attention and result suites; Engine `proactive-integration.test.ts`,
`task-confirmation-service.test.ts`, existing `tasks/{dispatch,lifecycle}.test.ts`
and connected execution/MCP/Action suites; Desktop `task-configuration.spec.ts`,
`task-configuration-races.spec.ts`, `task-confirmations.spec.ts`, `proactive.spec.ts`,
`task-workspace-races.spec.ts` and existing confirmation lifetime/focus suites.
No prior-failing Electron files were supplied for this initial implementation.
The controller owns the complete exact-head gates and independent Review.

## Baseline disposition

The assigned Issue records #99 closed and PR #100 merged at
`f441f9004cedccb8b1ec9879915c212f497ee6a1`. Its supplied latest historical
summary reports 113 isolated Electron passes at
`0f34bfa9504c3af1856070d9f2f4373af9ee29fd`. Earlier #99 validation-pending
STATUS passages are historical implementation records. This container has not
independently inspected those complete controller logs and does not present
that summary as evidence for Issue #101 or the current diff.

Final locally executed checks (Node 22.22.3):

- `node --experimental-strip-types --test /tmp/wivyn-manual-tests/manual-configuration.test.ts /tmp/wivyn-manual-tests/attention-controller.test.ts /tmp/wivyn-manual-tests/confirmation-recovery.test.ts`: **35 passed**, zero failures (8 new configuration, 15 attention and 12 recovery). Temporary copies rewrote only local `.js` suffixes to `.ts`; type-only contract imports were erased by Node, with no runtime contract substitution.
- `node --experimental-strip-types --test /tmp/wivyn-manual-tests/manual-configuration.test.ts`: **8 passed** after the final independent-origin assertion. Related unchanged attention/recovery source was not rerun unnecessarily.
- `node --experimental-strip-types --check <file>` for the 10 changed/new non-JSX `.ts` source/tests/specs: passed. Both changed/new `.tsx` components remain pending host JSX/typechecking.
- `node scripts/check-docs.mjs`: passed, 100 Markdown files / 666 local links.

These initial local checks did not execute dependency-backed React/native/disk or
Electron tests. The supplied host run below subsequently executed the core tests;
it is not a pass for the revised source or complete Electron acceptance. Final controller
commands remain frozen install, docs, typecheck, full tests, smoke, build,
bundle-check and complete `pnpm e2e:isolated`, followed by fresh independent Review
at the exact final head. This local record does not satisfy A12.


## Supplied native failure and unavailable-tool regression correction

The controller's run at `616a482f0e8adfd6c5724fe06dad66bd951c851a`
completed frozen installation with `--ignore-scripts`, documentation validation
(100 Markdown files / 666 local links) and full typechecking. Core/integration
execution reported **627 passed / 628 total**, with one failure:
`configured subset resolves real native authority: workspace read succeeds,
omitted Web cannot execute, later grants cannot widen the task` in
`apps/engine/src/proactive-integration.test.ts:639`. It exhausted the existing
bounded poll waiting for `needs_attention` after an omitted `web_search` call.
Script tests, smoke, build, bundle-check and isolated Electron were not reached.
There is no supplied independent Review or prior failing Electron file.

Source diagnosis: the task configuration explicitly sets native `modelTools` to
its chosen tools. Existing native Web tests verify that unoffered names return a
`not available` tool response and cannot run their implementations. A refusal
before a native ToolTask exists does not establish an uncertain execution.
The shared production `refreshTask` projects attention from failed/aborted
ToolTasks or their committed `isError` results; a native submission can instead
commit its model's subsequent final answer after an unavailable-name refusal.
The supplied failure identifies the unsatisfied attention predicate; it contains
no dump of the actual terminal row. This coding container cannot independently
replay that Harness sequence because dependencies are absent.

The corrected connected regression retains the selected-workspace read and
later-grant/review-conflict/revocation assertions. The omitted-Web phase now
requires the synthetic model's committed completion, checks both physical
provider requests still offer workspace reading but omit Web, and matches the
exact refused tool-call ID and `not available` response. It requires zero Web
implementations, zero charged tool executions and exactly two charged physical
model sends. Full keyless reopen preserves both tasks' complete accounting;
same-identity retries add neither sends nor implementations. This verifies the
actual authority boundary without imposing a new attention policy.

A new default-discovered native regression in
`apps/engine/src/tasks/service.test.ts` exercises the shared production
`refreshTask` path with an installed but unoffered synthetic tool. It requires
the actual refusal response, zero implementations and native ToolTasks, a
committed answer with completed status, and unchanged result/dispatch counts
through Harness reopen and original retry. The historical adapter used by that
fixture shares `refreshTask` with the production lifecycle module. The connected
configured-budget regression remains the production admission/accounting proof.
Neither regression changes product authority, lifecycle semantics, assertions
for real uncertain/failed execution, timeouts, retries or the trusted harness.

Revised native execution and TypeScript results are **pending_host/unrun**.
Related host checks are the failed configured-subset case in
`proactive-integration.test.ts`, the new lifecycle case in `tasks/service.test.ts`,
existing `web/native.test.ts` modelTools denial, `workspace-tools.test.ts`, and
`tasks/{dispatch,lifecycle}.test.ts`. Existing configured request/tool/deadline
and disk-custody cases passed in the supplied failed run; those historical
results do not establish a corrected full-suite pass. The host still owns all
exact-head mandatory gates, complete isolated Electron and fresh independent Review.


Rework-local checks actually executed on Node 22.22.3:

- `node --experimental-strip-types --check apps/engine/src/proactive-integration.test.ts`: passed.
- `node --experimental-strip-types --check apps/engine/src/tasks/service.test.ts`: passed.
- `node scripts/check-docs.mjs`: passed, 100 Markdown files / 668 local links.

These checks do not execute either native regression or establish TypeScript
correctness. pnpm/dependencies, TypeScript, Electron and Docker remain unavailable;
no repeated dependency-backed test attempts were made. Revised native execution,
full exact-head verification, complete isolated Electron and independent Review
remain pending_host/unrun. The implementation and authored regressions remain
ready_for_validation without asserting acceptance.


## Supplied four-file Electron failures and configuration corrections

The controller's full run at
`d732bc7a36ea838b0cb28aaeb8e44682a5485dcf` passed frozen dependency
installation, docs (100 files / 668 links), complete typechecking, **629
core/integration tests**, **24 script tests** (one additional platform skip),
smoke, build and bundle-check. The complete isolated Electron suite reported
**116 passed / 120 total** in 26.7 minutes. That is failed final validation,
not acceptance. The corrected omitted-tool native integration and added native
lifecycle regression passed in this run, superseding their earlier execution
limit for that historical source. No fresh independent Review pass is supplied.

All four Electron failures are addressed within configuration or spec-local setup:

1. `tests/desktop/execution.spec.ts`, combined Web/MCP/Action task: the fixture
   attempted to parse a native unavailable-tool response as MCP JSON. The task's
   configuration had already initialized before MCP enablement; preserving choices
   correctly left that later grant unselected. The journey now establishes the
   original two-choice configuration, enables MCP through its existing owner
   controls, explicitly refreshes, verifies the new exact public MCP choice is
   unchecked, selects it and checks the complete ordered final review. Existing
   real Web/MCP result, one-task, no-publication-before-approval, exact Action
   approval and published-file assertions remain. The shared provider/parser and
   trusted fixture are unchanged.
2. `tests/desktop/proactive.spec.ts`, definite current-policy refusal: `uncheck()`
   tried to verify a checkbox after its saved-choice row had been removed.
   The journey now focuses that exact unavailable choice, presses Space and
   requires its removal plus focus on **Refresh task capabilities** before the
   unchanged editable-draft, empty review, explicit confirmation and one native
   completion/provider-count assertions. The product transfers focus at React
   ref detachment only while the disappearing input still owns focus.
3. `tests/desktop/task-configuration-races.spec.ts`, changed-label saved choice:
   the same disappearing-target assertion failed. The supplemental mounted
   production workspace now uses Space plus retired-row/focus assertions and
   checks the current replacement remains enabled but unchecked. All delayed
   success/failure, frozen-review, origin/remount/disconnect and zero-admission
   assertions remain. Focus restoration uses `preventScroll` and does not change
   capability selection, source, review or recovery authority.
4. `tests/desktop/task-confirmation-lifetimes.spec.ts`, size preflight: its local
   synthetic discovery minted 64 new UUIDs on every read. Refresh after definite
   refusal therefore correctly produced a second changed-selection alert, making
   the original scalar alert assertion ambiguous. The spec now generates its
   bounded 64 choices once per mounted scenario. It retains the same maximum
   escaped labels/instructions and Main size rejection, and additionally requires
   exactly one alert, no unavailable saved selections, an enabled fresh-review
   control and all 64 choices still selected. Zero custody, native task and
   provider assertions remain; production warnings are not suppressed.

Before product changes, a production-controller regression reproduced immediate
saved-row retirement on explicit removal. Another distinguishes stable maximum-
size discovery from genuine UUID replacement after returning to configuration.
Both are default-discovered in `features/tasks/manual-configuration.test.ts`;
all **10 configuration controller tests passed locally** on Node 22.22.3 using
temporary copies with only the local `.js` import rewritten to `.ts`. They
validate controller transitions, not mounted DOM focus, native custody or Electron.
The two affected Electron journeys add the actual focus-removal assertions.

Host rework must first rerun the four supplied failing files, in the unchanged
trusted Linux/Xvfb environment:

- `tests/desktop/execution.spec.ts`
- `tests/desktop/proactive.spec.ts`
- `tests/desktop/task-configuration-races.spec.ts`
- `tests/desktop/task-confirmation-lifetimes.spec.ts`

Related coverage includes `ManualTaskConfiguration.test.ts`, the configuration
controller suite, `task-configuration.spec.ts`, and existing confirmation focus,
recovery, admission and native authority/accounting suites. The focused rerun is
diagnostic only. Corrected-head full docs/typecheck/tests/smoke/build/bundle-check,
the complete isolated Electron suite and fresh independent Review remain
**pending_host/unrun**. No manifest, dependency, permission/accounting policy,
shared fixture, runner, timeout or retry setting changed.

Current rework checks actually executed on Node 22.22.3:

- `node --experimental-strip-types --test /tmp/wivyn-101-electron-rework/manual-configuration.test.ts`: **10 passed**, zero failures. The temporary source/test copies change only the local import suffix from `.js` to `.ts`; no runtime contract implementation is substituted.
- `node --experimental-strip-types --check` passed for `manual-configuration.test.ts` and all four changed Desktop specs. This checks non-JSX TypeScript syntax only; the changed React component remains pending host JSX/typechecking.
- `node scripts/check-docs.mjs`: passed, 100 Markdown files / 669 local links.

No revised Electron, React, dependency-backed or independent Review pass is
claimed. The supplied 116/120 result remains failed historical evidence.
