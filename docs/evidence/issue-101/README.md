# Issue #101: configure a manual task before final confirmation

Implementation and authored regressions are ready for host validation. This page
records source coverage and local observations, not acceptance or a full-suite pass.
The initial assignment had no prior Review findings. Supplied validation first
identified a native assertion failure; the subsequent complete Electron run
reported four failures. A later passing complete run received independent Review
REWORK for three uncovered configuration/validation/focus defects. All records
and their scoped corrections appear below. A subsequent independent Review found
remaining new-attempt entry focus transitions; their corrections are recorded below.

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
| A3: exact validation, boundaries, accessible errors | Pure controller tests cover each minimum/maximum and immediately outside, precision-losing fractions, exponent/decimal underflow, blanks/nonfinite/fractional text and direct activation. Static controls test associates error IDs and text; mounted native journey submits invalid fields with mouse/Enter, checks preserved text/focus and corrections. |
| A4: cancel/edit never admits; ordinary in-window drafts retained | Controller review copies/fresh identities; mounted cancellation/media journey checks no task/custody/provider calls. Existing cleanup/lifetime tests retain admitted-versus-unsaved decisions; explicit editing preserves valid fields/checkboxes. |
| A5: chosen real authority, no omitted tools/new-grant widening | Native configured workspace read returns actual file content; omitted Web refusal is verified by the native provider transcript, zero implementations and zero charged tool executions; later Web grant cannot enter old task. Native label-change/refusal and changed-review conflicts remain. Actual Electron selected-Web tasks omit workspace/Action tools; existing Action-approval/revocation suites remain unchanged. |
| A6: chosen physical request/tool exhaustion and absolute deadline persist | New connected configured-budget cases count real HTTP retry sends and native Web implementations, enforce zero/one tool allowance, compare complete accounting after reopen and retry. Empty keyless task expires without dispatch. Existing `tasks/dispatch.test.ts` and `tasks/lifecycle.test.ts` retain safe-replay, charge-before-effect, burned reservations, native deadline and rollback coverage. Electron tests compare chosen limits/counters/deadline after full quit/reopen. |
| A7: discovery ordering, duplicate labels, unavailable/removed/changed selections and stale replies | Pure controller races and saved-window-state checks; `task-configuration-races.spec.ts` mounts production workspace with held public discovery for late success/failure, origin, disconnect and remount; native later-grant checkbox journey preserves none. Unavailable-choice removal now checks the retired row and focus return; bounded size-test discovery retains stable UUIDs while real replacements still invalidate selections. Controlled-port mounted evidence is supplemental, not native authority evidence. |
| A8: separately configured saved attention continuation | `proactive.spec.ts` retains genuine archived/later-page cross-chat attention, stopped-proof/Action checks and capacity/evidence assertions; now configures empty selection plus 3/0/123456 limits, checks original instructions/source/link, cancels, reviews again and fully restarts after linked lost ACK. `task-workspace-races.spec.ts` preserves completed-row continuation coverage with the explicit configuration step. |
| A9: committed lost ACK and full restart preserve exact review | Existing mounted `task-confirmations.spec.ts` committed-ACK journey now chooses one of two capabilities plus 3/0/123457 limits, compares exact saved payload and authoritative accounting after full Engine/Electron restart, and cleans without resend. `task-confirmation-service.test.ts` crosses production config → real Main disk custody → private read-only comparison → full Engine/custody recreation with ordered two-choice nondefault payload and mismatch rejection. |
| A10: saved-before-forward and linked original recovery | Existing Skills full-restart journey now confirms empty selection and nondefault 3/0/123457 allowance. New linked saved-but-withheld full-restart journey retains Web-only 2/0/234567 review through current-policy refusal, read-only reconciliation and explicit original retry. Exact identities/file/one-task/provider-count checks remain. Existing recovery/lifetime/corruption/private-boundary tests retain uncertainty guards. |
| A11: mounted keyboard, media, focus and preservation | Native configuration journeys cover Space/Enter/Tab, field errors, composition/229, explicit edit/cancel/confirm, 760×560/900×700, light/dark, forced colors/reduced motion and wrapped exact review. Supplemental held-discovery workspace tests exercise asynchronous focus/state and focus return when a saved-choice checkbox is removed. `task-configuration-focus.spec.ts` covers Enter/Space review and continuation cancellation through discovery failure/success and deliberate focus movement. Real-file lifetime tests cover both cleanup paths across disconnect/reconnect without remount or resend. Entry-focus journeys hold lookup and discovery, invoke both continuation entry callbacks with Enter/Space, assert enabled focus without manually focusing the destination, and cover deliberate moves plus stale-request fences. Initial lookup rejection, mismatched identity and stopped-proof refusal return focus to the enabled entry or explicit retry control; repeated retry failures, navigation and zero-effect assertions are covered as well. Existing chat, Find/reader/filter/pins, result/attention/Action, Inbox/routines, lost-ACK/absence and isolation assertions remain part of complete host suite. |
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

## Independent Review corrections: disconnected settlement, exact text and focus

The supplied independent Review at
`0c9399c00412dffbd1e95a91397aa5b669cc1d43` records successful frozen
installation, docs, full typechecking, **631 core/integration tests**, **24 script
tests** (one platform skip), smoke, build, bundle-check and **120/120 isolated
Electron tests**, following a 19-test focused diagnostic pass. Review nevertheless
returned **REWORK** for three uncovered defects in A3/A11, so A12 was not accepted.
These are supplied historical results, not checks executed by Coding or evidence
for the corrected source. This assignment lists no prior-failing Electron files.

Two new default-discovered controller regressions were run before implementation:
**10 passed, 2 failed** on Node 22.22.3. The precision case accepted
`0.99999999999999999` model requests as 1; the disconnected-reset case retained
its frozen review after `begin`. After the scoped corrections all **12 passed**.
The reset regression covers `begin`, `restore` and `edit`, blocked offline
editing/discovery/review, refreshed configuration after reconnect, fresh identities
and an unchanged original immutable review. The precision regression covers all
three fields, fractions just outside boundaries, lost fractional precision,
exponent underflow, decimal underflow and unsupported hexadecimal/exponent notation.
Rejected text remains exact with associated errors; correction clears each error.

The three findings and corrections are:

1. **Disconnected authoritative cleanup (A11; related A4/A9/A10).** Local
   `begin`, `restore` and `edit` can retire the configuration review while
   disconnected. Connection and mounted-lifetime guards still forbid discovery,
   field/content changes, selection and review; a fresh offline reset reports
   unavailable. Admission/custody settlement and its exact-identity comparison
   remain unchanged. Two mounted regressions in
   `tests/desktop/task-confirmation-lifetimes.spec.ts` hold real Main-file cleanup,
   disconnect the production workspace, complete either automatic or recovery
   acknowledgement, reconnect and configure a new review without remount. They
   assert fresh task/request identities, edited allowance/instructions, empty
   custody, one original native task, **one admission call** and zero provider
   sends. Only the spec-local reply timing/connection presentation is controlled;
   Main, preload, Engine and the file remain real.
2. **Exact allowance representation (A3).** Validation checks trimmed unsigned
   decimal digits before converting and applies the unchanged safe-integer/range
   bounds afterwards. Decimal fractions, exponent/hexadecimal notation and
   underflow cannot become an accepted integer through floating-point rounding.
   Help/error text states decimal digits only. The existing mounted native
   validation journey in `tests/desktop/task-configuration.spec.ts` now submits
   precision-losing fractions immediately outside every field's bounds and tool
   underflow through mouse and Enter; it verifies retained input, associated
   errors/focus, no review and successful correction. Its existing zero
   task/custody/provider and keyboard/media assertions remain.
3. **Cancellation and failed-discovery focus (A11).** Review return chooses
   capability Refresh if discovery is unavailable. Removing a focused **Cancel
   new attempt** requests Refresh after returning to ordinary configuration.
   Focus waits for enabled configuration, uses `preventScroll` and respects a
   deliberately focused control. Successful review return still targets Review
   (or instructions for an empty draft). New supplemental mounted production
   workspace coverage in `tests/desktop/task-configuration-focus.spec.ts` exercises
   **Edit configuration**, **Cancel review** and **Cancel new attempt** with both
   Enter and Space. Each covers held-then-failed discovery, deliberate focus
   movement during the hold, successful discovery, composing/keyCode-229 guards,
   retained ordinary instructions/allowance/choices, zero admission calls and zero
   real custody/tasks/provider sends. Controlled discovery/detail ports are
   supplemental focus evidence, not native authority or restart evidence.

Affected host checks are the three Desktop files above, the default-discovered
configuration controller and static control tests, and existing admission,
confirmation recovery/focus, task configuration races, continuation and restart
suites. The host owns focused diagnostics and then complete exact-head validation;
no focused pass substitutes for the full Electron suite or fresh independent
Review. Corrected-head dependency-backed React, JSX/typechecking, native/Electron
execution and all final gates remain **pending_host/unrun** here. No manifest,
dependency, policy, custody format, shared fixture, trusted runner, timeout or retry
setting changes are included.


Corrected-source local checks actually executed (Node 22.22.3):

- `node --experimental-strip-types --test /tmp/wivyn-101-review-rework/manual-configuration.test.ts`: **12 passed**, zero failures, after adding negative exponent underflow coverage. Temporary source/test copies rewrite only the local `.js` import suffix to `.ts`; no runtime contract implementation is substituted.
- `node --experimental-strip-types --check` passed for `manual-configuration.ts`, `manual-configuration.test.ts`, `task-configuration.spec.ts`, `task-confirmation-lifetimes.spec.ts` and `task-configuration-focus.spec.ts`. This validates non-JSX syntax; embedded test bundles and changed React components still require real JSX/typechecking and mounted execution.
- `node scripts/check-docs.mjs`: passed, **100 Markdown files / 670 local links**.

These focused local results do not satisfy final A12. All mandatory corrected-head
host commands and fresh independent Review remain pending_host/unrun.


## Independent Review correction: focus when entering a new attempt

The supplied Review at `f7ac77ac82301280643b13f4e3db1ca40d29ab84`
records successful frozen install, docs, full typechecking, **633 core/integration
tests**, **24 script tests** (one platform skip), smoke, build, bundle-check and
**128/128 isolated Electron tests**. Previous disconnected-settlement, precision
and cancellation-focus corrections passed. Review nevertheless returned **REWORK**
for one uncovered A11 transition, preventing final A12 acceptance. These supplied
historical results do not validate the corrected source. This assignment lists no
prior-failing Electron files.

Before editing product code, Coding executed the actual production `run` and
`reviewRetry` functions extracted from `TaskWorkspace.tsx` and stripped with Node
22.22.3 `stripTypeScriptTypes`, using held task/discovery ports and a model of a
disabled focus destination. The diagnostic failed its final-focus assertion and
recorded `busy=true → begin → focus while busy=true → busy=false`. This is an
asynchronous function reproduction, not a mounted DOM or Electron execution.
Mounted regression cases were authored before the product correction in the
existing automatically discovered `tests/desktop/task-configuration-focus.spec.ts`.

`reviewRetry` now captures a pending focus request before its first await instead
of focusing while `run` is busy. A post-render effect consumes it only once the
controls unlock, lookup/configuration have completed, and the exact continuation
version, originating conversation and earlier task still match. Both successful
and failed discovery can focus enabled **Cancel new attempt** with `preventScroll`.
A lifetime-scoped focus listener retires the request when the owner moves focus
during either read, even if that control subsequently blurs back to body. Origin
unmount, continuation/detail changes, cancellation/version changes, disconnect and
unmount retire or invalidate stale requests. Disconnect also advances the
continuation version so a reply after reconnect cannot revive an older entry.
No admission, custody, Engine authority or accounting behavior changes.

Six added mounted scenarios use the production workspace with spec-local public
lookup/discovery timing controls:

- Enter from a history row and Space from exact saved detail, each with successful
  and failed discovery. Both task lookup and capability discovery are held;
  assertions require the destination disabled during the hold and enabled/focused
  after unlock, without manually focusing that destination. Each scenario also
  moves focus during lookup, during discovery, and to another control followed by
  blur, verifying no later focus theft. Ordinary drafts survive cancellation;
  configuration creates zero admissions, custody entries and provider sends.
- Held lookup and held discovery separately cross disconnect/reconnect, origin
  change, exact-detail/continuation change and remount. DOM focus events count
  actual entry transfers; released stale replies cannot transfer focus or admit.
  Navigation uses spec-local prop changes without manually moving focus, so focus
  movement cannot mask a missing identity/lifetime fence.

These controlled-port mounted tests are supplemental focus/state evidence. Existing
native subset/empty-authority, linked attention, custody and full Engine/Electron
restart journeys remain the authority/recovery evidence. The related host tests
are `task-configuration-focus.spec.ts`, `task-configuration-races.spec.ts`,
`task-workspace-races.spec.ts`, `proactive.spec.ts`, `task-configuration.spec.ts`
and `task-confirmation-lifetimes.spec.ts`, plus existing Renderer attention,
configuration, admission and recovery tests. The host owns focused diagnostics,
all mandatory exact-head commands, the complete isolated Electron suite and fresh
independent Review; a focused pass cannot satisfy A12.

Correction-local results actually executed:

- The pre-correction asynchronous production-function reproduction failed its
  enabled-destination focus assertion as described above.
- `node --test /tmp/wivyn-101-entry-focus/verify.mjs`: **10 passed**. This temporary
  diagnostic executes extracted production `run`, `reviewRetry`, pending-focus
  effect and focus-listener callbacks with modeled commit/focus and controlled
  reads. It covers successful/failed discovery, no premature focus, deliberate
  lookup/discovery moves, move-then-blur, obsolete version, single consumption and
  `preventScroll`. It does not execute React, real DOM disabling or Electron and
  is not a substitute for the default-discovered mounted regressions.
- `node --experimental-strip-types --check tests/desktop/task-configuration-focus.spec.ts`:
  passed non-JSX TypeScript syntax; the embedded JSX bundle and changed production
  React component require host JSX/typechecking and mounted execution.

Dependencies, pnpm, TypeScript, Electron and Docker remain unavailable here. All
corrected-head dependency-backed and mounted checks, complete exact-head validation
and fresh independent Review remain **pending_host/unrun**. No dependency,
manifest, policy, shared fixture, trusted runner, timeout or retry changes are
included. Implementation and authored regressions are ready_for_validation.

`node scripts/check-docs.mjs` passed after this correction: **100 Markdown files /
671 local links**. This documentation result does not execute the authored
mounted regressions or satisfy final validation/Review.


## Independent Review correction: failed initial continuation lookup

The supplied Review at `c6a259bc550dcd66409eb116ef7a03884ff4155e`
records successful frozen install, docs, full typechecking, **633 core/integration
tests**, **24 script tests** (one platform skip), smoke, build, bundle-check and
the complete **134/134 isolated Electron suite**. Prior corrections passed, but
Review returned **REWORK** for an uncovered initial-lookup failure under A11;
A12 therefore remains unaccepted. These are supplied historical results, not
checks executed by Coding or evidence for the corrected source. This assignment
lists no prior-failing Electron files.

Before the product correction, a local diagnostic executed the actual extracted
production `run`, `reviewRetry` and pending-focus effect with a held-then-rejected
lookup. Node 22.22.3 type stripping removed annotations only. Modeled disabling
returned focus to body, the operation displayed an error and unlocked, and the
final enabled-initiator focus assertion failed (**0 passed / 1 failed**). This
reproduces the asynchronous function path; it does not execute React or real DOM.
Mounted regressions were added before changing production code.

The pending request now distinguishes pending lookup, configured continuation and
failed/refused lookup. Existing exact identity and stopped-proof validation stays
inside the lookup path; rejection/refusal rethrows to existing fixed-safe error
and explicit retry handling. Only a still-current request records the failed
outcome. After controls unlock, that outcome restores an enabled, connected,
keyboard-focusable initiator or the existing **Retry original task operation**
control. The fallback also covers a retry whose original error control was
removed during the wait. Focus uses `preventScroll`; the request is consumed only
after finding an enabled destination or deliberately invalidating its outcome.
Existing connection, continuation version, mounted lifetime, selection and
focus-movement fences remain. A failed lookup does not create configuration,
review, custody or task admission and never retries automatically.

The existing default-discovered `tests/desktop/task-configuration-focus.spec.ts`
now adds four mounted scenarios: Enter and Space from each of history and exact
saved detail. Each holds then rejects lookup, supplies a mismatched task identity,
and supplies an open attention task without stopped proof. Assertions cover final
enabled initiator focus without manually focusing it after failure, deliberately
moved focus (including move then blur), retained ordinary drafts, no new
configuration/review, exactly one lookup per activation, and zero admission,
real native task, custody and provider effects. An explicit retry is held and
rejected again to assert focus on its replacement retry control; only a subsequent
explicit retry enters unconfirmed configuration. No successful lookup itself
admits work.

A fifth mounted scenario extends the existing stale-request matrix with rejected
lookup after disconnect/reconnect, origin change, selected-detail change and
remount. It counts all actual DOM focus changes after navigation, rather than
only successful configuration-entry focus, so stale failure recovery cannot steal
focus unnoticed. Existing successful/failed-discovery entry and cancellation tests
retain their assertions. These controlled-port scenarios are supplemental mounted
focus/state evidence; native authority and complete restart journeys remain
separate required evidence.

Correction-local results actually executed:

- The pre-correction extracted-function reproduction failed its final focus
  assertion as described above; the same focused diagnostic passed after the fix.
- `EXPANDED=1 node --test /tmp/wivyn-101-lookup-focus/check.mjs`: **40 passed**.
  Temporary diagnostics execute extracted production functions/effect/listener
  callbacks with controlled ports and modeled commit/focus. They cover rejection,
  identity mismatch, stopped-proof refusal, successful and failed discovery,
  deliberate moves/blur, obsolete versions, disconnect, unmount, removed or
  nonfocusable initiators, enabled destinations, explicit retry retention and
  `preventScroll`. These are not default-discovered repository tests or real
  React/DOM/Electron execution.
- `node --experimental-strip-types --check tests/desktop/task-configuration-focus.spec.ts`:
  passed non-JSX syntax. Changed production JSX and embedded spec bundles still
  require real typechecking, bundling and mounted execution.

Related host tests are the changed `task-configuration-focus.spec.ts`, existing
`task-configuration-races.spec.ts`, `task-workspace-races.spec.ts`,
`task-configuration.spec.ts`, `proactive.spec.ts`, confirmation lifetime/recovery
journeys and Renderer attention/configuration/admission tests. Host focused
execution is diagnostic only; all mandatory exact-head commands, the complete
isolated Electron suite and fresh independent Review remain required.

pnpm, dependencies, TypeScript, Electron and Docker are unavailable here. Revised
JSX/typechecking, mounted tests, complete final validation and independent Review
are **pending_host/unrun**. No dependency, manifest, policy, custody, accounting,
shared fixture, trusted runner, timeout or retry-setting change is included.
Implementation and authored regressions are ready_for_validation.

Documentation validation after this correction passed:
`node scripts/check-docs.mjs` — **100 Markdown files / 672 local links**.
This result does not execute mounted regressions or satisfy final acceptance.
