# Issue #99: confirmed manual-task recovery

This source adds Main transport custody, exact private Engine comparison and
Renderer recovery for confirmed manual tasks, including separately reviewed linked
continuations. It does not add an execution queue, task runtime, dependency,
native durable format, permission, automatic retry, expiry or eviction.

## Reported gap and connected implementation

Supplied validation first reported a Desktop custody-test typecheck failure, then
three failures and later two focused failures in `tests/desktop/task-confirmations.spec.ts`;
the records below separate those source heads and their results. Initial source inspection found `createTaskAdmissions` storing only a Renderer Map and
TaskWorkspace retaining that controller in a WeakMap. Main's v7 handler forwarded
`task_admit` without a saved reviewed envelope. Public task detail could not prove
the original ordered public capability review. This establishes the process-loss
gap by source inspection; no unavailable baseline runtime failure is claimed.

The additive envelope/order/cleanup contract was documented in
[CONTRACTS](../../CONTRACTS.md#private-task-confirmation-custody-v12-issue-99) and
[architecture](../../ARCHITECTURE.md#issue-99-main-custody-of-confirmed-manual-admissions)
before wiring Main and UI behavior. Existing accepted runtime/transport decisions
remain in force.

- Contracts: strict reviewed input, journal, summary, v12 compare, fixed custody
  methods/replies, complete serialized byte checks and correlation/review binding.
- Desktop: real private file read/write; bounded fatal UTF-8 parsing, duplicate
  rejection, mode-0600 temporary write/chmod/rename, uncertainty latch, independent
  origin ordering, capture before worker forward and sealed/drained shutdown.
- Engine: direct keyed snapshot comparison on lifecycle admission ordering;
  private worker arrival ordering prevents comparison overtaking an earlier manual
  admission after timeout. Both public indexes, native binding/reverse identity,
  exact catalog positions, immutable manual review and persisted digest are checked.
  No detail refresh, new document, commit, allowance, wake or execution is used.
- Renderer: shared recovery independently discovers saved bindings and reads one
  exact review; generations fence destination, discovery and connection/lifetime
  changes. Both manual entry points use the same custody. Explicit matched
  acknowledgement and absent retry/release preserve authority and original IDs.
  Current-policy refusal cannot widen the saved review. Cleanup uncertainty blocks
  new reviews until relaunch; loaded text remains inert/selectable/wrapped.

## Authored regression coverage

Desktop custody tests use the existing default-discovered `src/resident/*.test.ts` group; the root manifest is unchanged. No
dependency, trusted fixture/runner, Docker, governance, security-policy or `.github`
file changed.

| Suite | Meaningful observations |
| --- | --- |
| `packages/contracts/src/task-confirmations.test.ts` | Complete normalized review; strict/version/duplicate checks; escaped UTF-8 limits; correlation, kind and ordered returned review |
| `scripts/task-confirmation-transport.test.mjs` | ESM callback installation/serialization without ambient require, exact withheld count, live unrelated traffic and observer/post restoration |
| `apps/desktop/src/resident/task-confirmations.test.ts` | Actual disk capture before forward; new controller rereads same file; private mode; independent A/B; capacity/changed reuse; malformed/unsupported/oversized journals; actual temporary-write/cleanup-rename failures; uncertainty; conditional cleanup and seal/drain |
| `apps/engine/src/tasks/lifecycle.test.ts` | Real native keyless absence without manifest; instrumented keyed read bound/zero commit and provider work; full immutable mismatch matrix; null proof/missing index; reopen |
| `apps/engine/src/task-confirmation-service.test.ts` | Production private-service strict request/reply roundtrip; real admission; immutable proof; same lifecycle/deadline/budget across keyless reopen |
| `apps/renderer/src/features/tasks/admission-recovery.test.ts` | ACK alone is insufficient; matching proof before acknowledgement; connection/panel lifetime fences |
| `apps/renderer/src/features/tasks/confirmation-recovery.test.ts` | Destroyed controller hydration, full exact review, absent/matched decisions, no automatic sends, A/B isolation, stale/disconnected/mismatched replies, repeated activation, refusal, cleanup uncertainty, discovery/compare reordering and property-key-order normalization |
| `apps/renderer/src/features/tasks/TaskConfirmationRecovery.test.ts` | Inert escaped exact review, original capability/linkage/budget and accessible state/action distinction |
| `tests/desktop/task-confirmations.spec.ts` | Actual mounted lost-ACK → full quit/keyless reopen → exact admitted proof/cleanup; Skills confirmation saved while one real worker post is withheld → full reopen/no auto-send → explicit original retry; independent A/B plus ordinary B chat; keyboard/composition/compact/media/disconnect |
| `tests/desktop/task-confirmation-lifetimes.spec.ts` | Actual Main file/bridge and production workspace: held cleanup across unmount/remount, B preservation/fresh review, mounted size/capacity rejection; synthetic timing/discovery/capacity seeding disclosed below |
| `tests/desktop/task-confirmation-focus.spec.ts` | Supplemental mounted production view/controller: held cleanup and discovery, failure/reconciliation, Enter/Space guards, focus transfer before action completion and respect for moved focus; actual bridge/native custody unchanged |
| `tests/desktop/proactive.spec.ts` | Existing genuine archived cross-conversation attention stopped-proof/closure, cancelled new review and separately confirmed linked attempt now includes lost ACK/full keyless restart/exact recovery without resubmit; existing remount test uses matched acknowledgement |

The undelivered Electron seam lives only in its spec and test-only callback module:
it uses `process.getBuiltinModule('events')` in ESM and temporarily observes
Main's EventEmitter to capture the existing utilityProcess on a genuine health
reply, restores that observation, then suppresses only the bounded selected
`task_admit` post(s), restoring the original post method after the bound or an
explicit restore. Three local Node regressions exercise the serialized callback,
its ESM environment, forwarding and restoration. The real mounted review, Main validation/capture and private
file stay live; all other worker traffic passes through. No task fault flag,
production fault API or shared-fixture change is added. The corrected seam has
local Node evidence, but its compatibility with the pinned actual Electron must be
established by controller execution. A seeded journal is not claimed as proof of
the mounted undelivered journey.

Direct native setup admissions in proactive/unread-Inbox/active-routine specs now
explicitly reconcile and acknowledge their exact accepted proof before preparing
another task in that origin. Their original domain assertions remain. The desktop
security allowlist adds only the fixed nested `confirmations` object.

## Actual local commands and results

Environment: isolated Linux task snapshot, Node **22.22.3**, no network, installed
dependencies, pnpm, TypeScript compiler, Electron or Docker. No install or repeated
unavailable suite command was attempted. No Git metadata/commit identity is
available here, so these are snapshot-local checks, not SHA-bound final evidence.

- Eight new dependency-free confirmation-controller tests and 15 existing
  attention-controller tests pass together: **23/23** with Node native TypeScript
  stripping. A temporary
  `/tmp/resolve-local-ts.mjs` loader resolves source `.js` relative imports to their
  existing `.ts` files, leaving test assertions and product files unchanged.
  Command: `node --experimental-strip-types --import /tmp/resolve-local-ts.mjs --test apps/renderer/src/features/tasks/confirmation-recovery.test.ts apps/renderer/src/features/tasks/attention-controller.test.ts`.
- `node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`:
  **5 passed**.
- `node --experimental-strip-types --check <each changed non-JSX .ts file>`:
  **27 changed non-JSX files pass** syntax checks. This is **not** TypeScript typechecking, JSX validation or
  dependency-backed execution.
- `node scripts/check-docs.mjs`: passed, **99 Markdown files / 651 local links**.

Contract, Desktop filesystem, native/private-service, admission-controller and
static React suites are authored but have not run in this container. All new or
changed Electron journeys are authored but unexecuted. None of these pure checks
is complete regression/acceptance evidence.

Related controller checks: new `task-confirmations.spec.ts`, changed
`proactive.spec.ts`, `inbox-unread.spec.ts`, `routine-active.spec.ts` and
`desktop.spec.ts`, plus existing task workspace/attention races, execution,
conversation/chat recovery, pins/filter/Find, results, Inbox and routines. The assigned prior-failed-Electron file is
`tests/desktop/task-confirmations.spec.ts`; the host reruns it first. Relevant
diagnostics never replace the full mandatory final suite.

## Supplied validation and custody fixture origin type

The supplied controller log for head
`3591fe417551cad473466fd18cd7430d12e8eafa` completed frozen dependency
installation with `--ignore-scripts` and documentation validation (99 Markdown
files / 651 local links). Contracts, Renderer, Web and Engine package typechecks
passed. Desktop typechecking then stopped with TS2345 at
`src/resident/task-confirmations.test.ts:38`: a plain string was passed to a
parameter inferred as `randomUUID()`'s UUID template type. Desktop-spec
typechecking and subsequent runtime, smoke, build, bundle and Electron checks
have no results in that supplied run. This is not a full validation pass.

Source inspection confirmed the failing default-inferred helper and its same-origin
replacement call. The helper now explicitly accepts
`ReviewedTaskAdmission['conversationId']`, the existing public DTO string type.
The regression obtains the origin from the reconciled proof, creates distinct
new task/request IDs for that same origin, rejects the old acknowledgement, and
checks the real file still contains B plus the new confirmation. All earlier
ordering, capacity, corruption and filesystem assertions remain. No cast, compiler
setting, product behavior, manifest, discovery path or harness changed.

Local commands:

- `node --experimental-strip-types --check apps/desktop/src/resident/task-confirmations.test.ts`: passed syntax stripping.
- `node --experimental-strip-types --check apps/desktop/src/task-confirmations.ts`: passed syntax stripping.
- `node scripts/check-docs.mjs`: passed; final counts are in the command output.

Syntax stripping does not typecheck or execute the real filesystem test. The
corrected Desktop compiler check and custody regression are **pending_host/unrun**
because this container still has no installed dependencies or TypeScript compiler.
Relevant first checks are Desktop typechecking and the default-discovered
`apps/desktop/src/resident/task-confirmations.test.ts` suite, followed by the
mandatory complete exact-head gates. The supplied prior-failed-Electron list is
empty; no focused Electron pass is claimed or substituted for the complete suite.

## Supplied Electron failures and ESM/label corrections

At supplied head `035fa23f963af5e866b70045ceaee2b63b15b445`, documentation,
complete typechecking, **597 core/integration tests**, **21 script tests** (one
platform skip), smoke, build and bundle checks passed. The complete isolated
Electron suite finished **104 passed / 3 failed** in 20.9 minutes. All failures
were in `tests/desktop/task-confirmations.spec.ts`. The linked native continuation,
ordinary chat preservation and mounted attention/workspace journeys passed in
that historical run. This is not a complete Electron or acceptance pass.

The committed lost-ACK journey failed on its second exact-label fill after
cancelling an unconfirmed review. The instructions label wrapped the controlled
textarea, whose changing default text can enter the label's text content. It now
uses a unique React ID and separate explicit label. The journey retains its
exact-label queries and now asserts the original draft is editable and unchanged
immediately after cancellation before repeating review. No waits, retries,
restart, identity, deadline, counter or provider assertions were removed.
Actual corrected DOM behavior remains pending host Electron execution.

Both undelivered journeys failed before capture with `require is not defined`
in the ESM Main evaluation. A regression using the original callback reproduced
that exact error locally (one failed test). The callback now uses the builtin
lookup supported by the pinned Node runtimes. A spec-only shared module lets
three default-discovered native Node script regressions exercise the same callback, including
its serialized function in a context without runner imports or require. Tests
check ordinary chat/comparison/close traffic, exact one/two-admission withholding,
worker receiver binding, automatic restoration after the bound and explicit early
restoration. The native journeys still require real mounted confirmation, actual
custody bytes, zero Engine admission/provider calls before full shutdown and only
explicit original retry afterward. No production fault API, shared fixture,
runner, manifest or permission changed.

Local commands/results for this correction:

- `node --test scripts/task-confirmation-transport.test.mjs`: **3 passed** after the reproduced require failure.
- `node --experimental-strip-types --check tests/desktop/task-confirmation-transport.ts` and `node --experimental-strip-types --check tests/desktop/task-confirmations.spec.ts`: syntax checks passed.
- `node scripts/check-docs.mjs`: passed; current counts are in the command output.

These Node checks are not TypeScript/JSX validation or actual Electron evidence.
The focused failed file, complete exact-head final gates and fresh independent
Review remain **pending_host/unrun** for the corrected source. The existing local
container still lacks installed dependencies, TypeScript, Electron and Docker;
no repeated unavailable suite command or corrected Electron pass is claimed.

## Supplied focused failures and cleanup focus/source binding corrections

At supplied head `c3e72808c20222a9a84d2096f55bfca6157a72b1`, docs,
complete typechecking, **597 core/integration tests**, **24 script tests** (one
additional platform skip), smoke, build and bundle checks passed. The host then
reran only `tests/desktop/task-confirmations.spec.ts`: **1 passed / 2 failed**.
The mounted committed lost-ACK/full-restart journey passed. The undelivered
journey reached admitted original retry and disk cleanup, then failed its Refresh
focus assertion. Independent A/B stopped while polling ordinary B's answer using
a no-argument snapshot read. This focused run did not execute the complete
Electron suite and establishes no acceptance pass.

The recovery view previously awaited the entire action and tested whether its
button was disconnected and the document body focused. React's control removal
can commit after that check, or before a later discovery read finishes. Source
inspection identifies this timing dependency; actual Electron reproduction cannot
run in the dependency-free coding snapshot. Focus now follows ref detachment at
the controls' removal, before DOM deletion, using `preventScroll` and only while
those controls still contain the active element. Failed cleanup keeps its controls
and focus; deliberate focus elsewhere stays there, including when discovery later
finishes. Existing authority/operation guards remain in the controller.

The new default-discovered `task-confirmation-focus.spec.ts` mounts the production
view and recovery controller with held synthetic custody ports in a separate real
Electron region. It covers both matched acknowledgement and absent release:
Enter/Space activation, repeated activation guards, failed cleanup, explicit
reconciliation, removal while discovery is held, focus transfer, and completion
after the owner deliberately moved focus. It checks the real bridge's summaries
and provider count are unchanged. This is supplemental focus coverage, authored
but **pending_host/unrun**, separate from the real native restart journeys. Its
held-discovery assertion detects the previous promise-dependent focus code.
A new default-discovered controller regression executes locally and confirms
that successful acknowledgement/release publishes exact removal before later
discovery completes, preserves B and never forwards an admission.

Connected Main/preload source confirms `getConversation()` remains the v1 root
snapshot regardless of selected conversation. The A/B journey now reads B by its
captured public UUID before sending, while waiting for its answer and after full
keyless restart. It verifies exactly one answered B request with the original
message/request identity, preserves that entire committed request across restart,
and separately verifies A's ordinary history stays empty. The Back navigation
also awaits its existing scheduled launcher-focus return before using the sidebar.
No selected-snapshot API, chat behavior, provider count, A/B custody assertion or
transport seam was changed.

Actual local checks on Node 22.22.3:

- `node --experimental-strip-types --import /tmp/resolve-local-ts.mjs --test apps/renderer/src/features/tasks/confirmation-recovery.test.ts apps/renderer/src/features/tasks/attention-controller.test.ts`: **24 passed** (nine recovery and 15 attention tests). The temporary loader only resolves source `.js` imports to existing `.ts` files.
- `node --test scripts/task-confirmation-transport.test.mjs`: **3 passed**.
- `node --experimental-strip-types --check tests/desktop/task-confirmations.spec.ts` and `node --experimental-strip-types --check tests/desktop/task-confirmation-focus.spec.ts`: syntax checks passed.
- `node scripts/check-docs.mjs`: passed; current counts are in the command output.

These checks do not execute JSX, typecheck the revised source or run Electron.
Corrected static rendering, typecheck and the two affected Electron files remain
**pending_host/unrun**, as do mandatory complete exact-head verification and fresh
independent Review. The host first reruns its supplied prior-failing file
`tests/desktop/task-confirmations.spec.ts`; related diagnostics include the new
focus spec, existing conversation-pin focus, task workspace/attention races,
proactive continuation and ordinary conversation/chat recovery. Final evidence
still requires the complete suite. No dependency, fixture, harness, manifest,
policy or permission change is included.

## Independent Review R1–R5 corrections

The supplied independent Review of head
`8b5eb065a7d0884badcd2f3af234aa7f0c0beaf6` examined the full 42-file diff
and matching SHA/diff-bound controller logs. It reports successful frozen install,
docs, complete typecheck, **598 core/integration tests**, **24 script tests** with
one additional platform skip, smoke, build, bundle-check, focused **3/3** Electron
and complete **108/108** isolated Electron tests. Review nevertheless returned
**REWORK** for R1–R5, failing A3/A6/A7/A8/A11 and therefore A12. That historical
suite pass does not establish acceptance or corrected-source evidence. Its binary
artifacts are not available in this coding snapshot.

| Finding | Correction and regression |
| --- | --- |
| R1: cleanup completion lost across panel lifetime | A session callback delivers exact successful cleanup independently of React subscriptions/generations. `createTaskAdmissions.resolve` checks the whole captured review before retiring an old attempt. View updates remain fenced, and stale settlement presentation no longer clears newer errors. Controller tests hold acknowledgement/release through disconnect/remount and preserve unrelated/replacement attempts. New mounted TaskWorkspace journeys hold real cleanup across unmount, verify actual file removal, preserve B and enable fresh review. |
| R2: definite bound rejection becomes unknown | An additive Main-only v12 custody `confirm` result carries an exact reviewed preflight proof (`confirmation_full`, `not_attempted`, `persisted: false`). Only a typed exception raised by custody before file mutation/forwarding can produce it. Preload validates correlation/kind/review and exposes the fixed rejection; the admission session retires only that rejected attempt, retaining editable text and truthful capacity/size guidance. Legacy v7 shapes remain unchanged. Contract and connected custody/result/controller tests cover size/capacity, unchanged disk/counters, uncertainty and a same-text forward error that must not claim preflight. Mounted regressions exercise size and the 65th origin through the actual bridge. |
| R3: active manifest ignored by absent branch | Comparison rejects an active reference to the requested task even if both indexes and its record are missing. A real Harness fixture seeds exactly that schema-valid contradiction and checks private error mapping, Main release/retry refusal, retained file, zero comparison commits/extra forwards/provider calls and unchanged manifest. |
| R4: native handles mistaken for provenance | Both production source registration and hidden task comparison validate native ID plus absent owner/parent metadata (omitted/undefined or null) through supported disposable `viewState` mounts. Missing conversation identity fails closed. No entries are traversed. The conservative bound remains 14 application document/view snapshot reads and two native handle lookups, including production source validation. Native fixtures cover owned/forked source registrations with exact ledgers and owned/forked hidden task mappings with exact public binding/reverse identity; comparison commits and provider calls are measured separately from fixture creation. |
| R5: cleanup uncertainty loses admitted status | Verified-admitted review is separate from transient messages. The uncertainty latch blocks decisions and dependent reviews through discovery/read failures and connection changes. The final announcement retains admitted work versus unresolved local removal. The new controller and static-rendering regressions model Main's latch: acknowledgement and subsequent summaries/reads fail, then disconnect/reconnect occurs. |

Two new production-controller regressions were executed before the recovery
correction. They reproduced the missing admitted prefix after latched summary
failure and the missing cleanup outcome after lifetime invalidation: **9 passed /
2 failed**. After correction, **all 11 confirmation recovery tests pass**. The
additional connected admission-session, custody, native and mounted regressions
are authored but cannot run without installed dependencies here. No unavailable
native/Electron baseline reproduction is claimed.

Actual local checks on Node 22.22.3:

- `node --experimental-strip-types --import /tmp/resolve-local-ts.mjs --test apps/renderer/src/features/tasks/confirmation-recovery.test.ts apps/renderer/src/features/tasks/attention-controller.test.ts`: **26 passed** (11 confirmation recovery and 15 attention tests). The temporary loader only maps relative source `.js` imports to existing `.ts` files.
- `node --test scripts/task-confirmation-transport.test.mjs`: **3 passed**.
- Node TypeScript syntax stripping passed for the changed non-JSX Contracts,
  Desktop, Engine, controller and Electron `.ts` sources. These checks are not
  TypeScript typechecking, JSX validation or native execution.
- `node scripts/check-docs.mjs`: passed; current counts appear in command output.

Affected default-discovered checks: `task-confirmations.test.ts` in Contracts and
Desktop resident tests; `confirmation-recovery.test.ts`, `admission-recovery.test.ts`
and `TaskConfirmationRecovery.test.ts`; Engine `tasks/lifecycle.test.ts` and
`task-confirmation-service.test.ts`. Actual Electron diagnostics include the new
`task-confirmation-lifetimes.spec.ts`, existing `task-confirmations.spec.ts`,
`task-confirmation-focus.spec.ts`, workspace/attention races, proactive continuation
and ordinary chat preservation. The supplied prior-failing Electron list is empty:
the preceding complete suite passed and these are independent Review findings.
The new size case controls capability discovery only; capture, preflight and the
bridge are real. The capacity case seeds synthetic valid custody while Electron
is stopped; it tests rejection, not the mounted capture-to-restart claim already
covered by the original journeys. Cleanup cases use actual native admission,
existing lost-ACK/withheld-post seams, real journal writes and held client cleanup
timing. No shared fixture, harness, dependency, policy or manifest is changed.

Corrected exact-head typechecking, dependency-backed unit/integration/static React
checks, the complete isolated Electron suite and fresh independent Review remain
**pending_host/unrun**. They remain mandatory acceptance gates; authored coverage
and local pure tests do not replace them.

## Native optional metadata and live-owner fixtures

Supplied controller validation at
`018d16ab39f25da37ec4acceed433a4ff80f0539` completed frozen installation,
docs (99 Markdown files / 658 links) and full package/Desktop-spec typechecking.
The core/integration run finished **603 passed / 4 failed / 607 total**. Its
failure stopped the command before script tests, smoke, build, bundle-check and
Electron; no later gate result is supplied for that head. The prior-failing
Electron list is empty. The failure is in product/tests, despite the outer report
saying `docker exited 1`; the Docker image build itself succeeded.

Three failures exposed the provenance predicate requiring explicit null for both
owner and parent. The ordinary native root was rejected, the valid private
absent/admitted roundtrip returned error, and matched lifecycle comparison returned
corrupt_store. Pi's native view omits absent optional fields. The predicate now
accepts only undefined/null absence for those fields, while retaining the matching
native ID check and rejecting present ownership/fork data, including malformed
falsy values. A missing conversation object or identity is still failure. Context
is passed explicitly from the existing callers, preserving the same background
context and allowing dependency-free mock-view testing without a Chord runtime.
The helper still performs one handle lookup, one view read and disposal, with no
commit, entry traversal, history refresh, wake, allowance change or dispatch.

The new default-discovered `apps/engine/src/tasks/native-provenance.test.ts`
reproduced the ordinary-view rejection with the original null-only predicate:
**1 passed / 1 failed**. Both tests pass after correction. They cover omitted,
explicit undefined, null and mixed absent fields; owned/forked and malformed
values; missing/mismatched identity and missing handle; exact context forwarding
and disposal. These are mock-port unit results, not native Harness evidence.
The temporary loader maps relative `.js` imports to existing `.ts` source only;
no dependency or native runtime is simulated in the final executed checks.

The fourth supplied failure occurred before the source corruption assertions:
the fixture selected an already-terminal native owner, and pinned Pi rejected
child creation with `Conversation owner task 22 is terminal`. Both source and
hidden-task corruption fixtures now first commit an answer for a real fork, then
hold a separate real generation and observe its dispatch. They select and assert
a nonterminal owner before creating the owned child through the supported API.
The source fixture bounds dispatch observation with a five-second deadline; the
hidden fixture uses its existing bounded condition polling. Neither relaxes native
owner validation or fabricates native state. Comparison/provider baselines are
established after the seeding work; all owned/forked rejection, unchanged records,
zero comparison commits/provider calls, immutable mismatch, read-bound and private
roundtrip/reopen assertions remain.

Actual local checks (isolated Linux, Node 22.22.3, no dependencies/TypeScript,
Electron, pnpm or Docker):

- `node --experimental-strip-types --import /tmp/resolve-local-ts.mjs --test apps/engine/src/tasks/native-provenance.test.ts`: **2 passed** after the reproduced predicate failure.
- Node syntax checks passed for `native-provenance.ts`, its new test, `agent.ts`,
  `compare-admission.ts`, `tasks/lifecycle.test.ts` and
  `task-confirmation-service.test.ts`. Syntax is not typechecking or native execution.
- `node scripts/check-docs.mjs`: passed; final counts are in command output.

Relevant host diagnostics are the two failed core files:
`apps/engine/src/task-confirmation-service.test.ts` and
`apps/engine/src/tasks/lifecycle.test.ts`, plus the new provenance unit file.
Related actual Electron coverage is `task-confirmations.spec.ts`,
`task-confirmation-lifetimes.spec.ts`, `task-confirmation-focus.spec.ts` and the
linked continuation/private recovery journeys in `proactive.spec.ts`.
Corrected native/TypeScript execution, subsequent ordinary gates, complete isolated
Electron and fresh independent Review are **pending_host/unrun**. The previous
R1–R5 corrections remain part of the source; the supplied failed run passed their
connected custody/session/latched-error tests and the active-manifest contradiction
regression, but establishes no complete acceptance. No dependency, fixture harness,
manifest, Docker, governance, security-policy or `.github` change is included.

## Normal confirmation proof before automatic cleanup

Supplied independent Review at
`ee4f0e692fb6be507d8aab4d2bf2ddc5d78e7246` reports successful frozen
installation, docs, complete typechecking, **609 core/integration tests**, **24
script tests** with one additional platform skip, smoke, build, bundle-check and
**112/112 isolated Electron cases**. It reviewed the full 46-file diff and matching
digest/postimages, but returned **REWORK** for A8/A11 and therefore A12. Earlier
R1–R5 corrections and native provenance fixtures passed that run. The remaining
finding is a separate normal-confirmation path; the historical suite pass is not
corrected-head acceptance.

`createTaskAdmissions.confirm` previously accepted a successful admission reply and
exact matched comparison, then attempted automatic acknowledgement without storing
or sharing the admitted fact. A Main cleanup persistence failure latched subsequent
summary/read operations closed. Recovery had never inspected the envelope, so it
announced generic uncertainty, while TaskWorkspace reported `Reply unavailable`.
The new default-discovered connected controller regression reproduced this with
**7 passed / 1 failed**, ending with `verifiedAdmitted: null` despite matched proof.

The admission session now records exact proof before the cleanup await and sends
an internal event to the shared recovery controller independently of React
subscriptions. It retains verified status for the matching unresolved attempt,
rejects another admission send and keeps the original envelope. Cleanup errors
are published separately from admission results; they cannot trigger absence-based
release. Recovery identifies the admitted task/source and unresolved local cleanup
through latched discovery/read failure, disconnect and panel recreation. Existing
current-proof guards remain, and proof for a different inspected envelope cannot
retarget its presentation. TaskWorkspace uses the same exact retained fact for
its initial/remounted and operation-failure announcements. A successful cleanup
still retires only its matching attempt after persistence.

The connected regression covers normal admission ACK → matched proof → held
automatic acknowledgement → cleanup failure → latched discovery/read refusal,
with and without removal of the panel subscription. It asserts the retained
verified envelope, uncertainty announcement, blocked replacement/retry and one
admission. A second regression covers transient cleanup failure with successful
discovery, explicit read-only reconciliation and rejection of unrelated proof.
A recovery regression also holds another destination's inspection and confirms
that the event cannot retarget it, while an older read of the same envelope is
fenced before proof is adopted. Existing ACK-only coverage now also checks that no verified event is published
until complete matching proof is accepted.

A new case in `tests/desktop/task-confirmation-lifetimes.spec.ts` mounts production
TaskWorkspace against the real bridge/Main/Engine. After the normal admission ACK
and matched proof, its existing client timing seam holds automatic cleanup. The
spec creates a directory at the synthetic journal's temporary-write path, then
releases cleanup to cause a real Main write failure. Assertions require an alert
identifying the admitted task, unresolved local removal, no `Reply unavailable`
copy, disabled retry/replacement controls, preserved file bytes, exactly one native
task, zero keyless provider calls and unchanged truthful reporting after panel
remount. This is authored actual-Electron coverage, **pending_host/unrun** here;
no production fault API, shared fixture or runner change is included.

Actual local checks in the isolated Node 22.22.3 snapshot:

- `node --experimental-strip-types --import /tmp/issue99-admission-loader.mjs --test apps/renderer/src/features/tasks/admission-recovery.test.ts apps/renderer/src/features/tasks/confirmation-recovery.test.ts`: **21 passed** after the reproduced failure (nine admission and 12 recovery tests). The temporary loader maps source `.js` imports to existing `.ts` files and supplies only `ProactiveErrorSchema.safeParse` using values extracted from the production enum. This executes production controllers with synthetic ports; it does **not** execute Zod/Contracts, native persistence or Electron.
- Node syntax checks passed for both changed controller modules, the connected
  controller test and the changed Electron spec. Syntax is not typecheck or JSX
  validation.
- `node scripts/check-docs.mjs`: passed; current counts appear in command output.

Related host checks are the default-discovered admission/recovery controller and
static recovery rendering suites, `task-confirmation-lifetimes.spec.ts`,
`task-confirmations.spec.ts` and `task-confirmation-focus.spec.ts`, plus existing
workspace/attention races and proactive continuation. The supplied prior-failing
Electron list is empty: the complete preceding suite passed, and this is an
independent Review finding. Revised dependency-backed typecheck/tests, complete
exact-head ordinary gates and isolated Electron, followed by fresh independent
Review, remain **pending_host/unrun**. The container has no installed dependencies,
TypeScript, Electron, pnpm or Docker. No repeated unavailable command, corrected
full-suite pass or new permission is claimed.

## Coding handoff and mandatory host evidence

Implementation and authored regressions are **ready_for_validation**. A12 remains
**pending_host/unrun**: the host owns exact-head frozen install, docs, typecheck,
complete tests, smoke, build, bundle-check, the complete actual OrbStack/Linux/Xvfb
Electron suite and fresh independent Review. Those checks cannot execute in this
dependency-free coding container; their absence is not an implementation blocker.
They remain mandatory before Issue acceptance. No Desktop/native
pass, timing improvement, native-platform accessibility/IME certification,
power-loss survival, encryption, secure-erasure or exactly-once effect claim is
made. The file contains private unencrypted instructions/selections outside Git;
only synthetic fixture data may enter artifacts. Permission/allowance editors
remain a separate milestone gap.

The supplied assigned history records #97/#98 completed/merged at
`26a074f6cbbfbbc383f14f32f170f03bc82fc24f`. Its 104-case summary at
`428d5d52796ac67b9d26a98b82fc5a046dc439c2` is historical supplied evidence,
not independently inspected logs or proof for #99.

## Acceptance map

Each criterion below is the assigned Issue's exact text. Implemented source and
authored tests are distinct from the local executed checks above.

- **A1: Explicit confirmation through either mounted manual-task entry point durably captures the complete reviewed envelope before any worker admission forward. Unconfirmed review/cancellation creates no recovery entry. Direct validated bridge calls obey the same custody rule. Bound/capacity rejection preserves existing records and performs zero forward calls.**

  Source: Main v7 capture guard, strict file/byte preflight, both shared workspaces. Evidence: Disk capture/capacity suite; both new mounted task entry-point journeys.

- **A2: After an unknown admission reply and complete Electron plus Engine quit/reopen, the recovery UI retrieves the original source conversation, task/request UUIDs, exact instructions, ordered capability UUIDs/labels, all allowance values and `retryOf`. Recovery works without the old Renderer object, task-history membership, archive-filter changes or forcing ordinary chat selection to the source.**

  Source: Summary discovery and exact read from Main disk custody; independent recovery panel. Evidence: Destroyed-controller test executed; mounted committed/undelivered full restart journeys authored.

- **A3: The strict private comparison proves complete immutable equality against Engine state, including persisted capability review. Task/request collisions, changed instructions, every budget field, capability ID/label/order changes, `retryOf`, wrong origin, missing proof and corrupt bindings cannot produce matched or absent success. Comparison is keyless, bounded and read-only, with zero new documents/commits, admission forwards, provider/tool calls, scheduling wakes or budget/deadline changes attributable to that operation.**

  Source: Task service compare and private v12 dispatch; same admission ordering, fixed keyed snapshots/digest. Evidence: Contract/native mismatch/read-count/zero-commit tests and production service roundtrip authored.

- **A4: For a genuinely committed admission whose ACK is lost, reopening recognizes the original admitted task without any resubmission. Exactly one native task conversation and original public task/request identity exist. Reconciliation/cleanup preserves the admitted task's start time, absolute deadline, original allowance, consumed counters and continuation link. Any later usage comes only from existing authorized execution, not recovery inspection.**

  Source: Matched proof cannot retry; exact acknowledged cleanup; native lifecycle untouched. Evidence: Executed matched-controller test; full lost-ACK/native lifecycle/reopen tests authored.

- **A5: For a confirmed and saved admission never delivered to Engine, reopening displays verified absence and does not admit anything. Only explicit Retry original confirmation forwards the original complete payload. Repeated activation/in-flight calls converge to one native task identity. Current-policy refusal retains safe recovery and never substitutes new capabilities, allowance or IDs. New grants cannot widen the saved review.**

  Source: Ordered absent recheck before explicit original retry; saved envelope unchanged. Evidence: Executed absent/refusal/repeated-activation tests; mounted withheld-post/full restart/retry authored.

- **A6: Unknown or failed reconciliation, disconnect, timeout, mismatched replies and corruption retain the original record and block retry/replacement/cleanup until a valid current comparison permits the relevant action. Late reads, forward replies and cleanup acknowledgements cannot settle another origin, restore stale retry eligibility or delete a newer confirmation. Read/navigation/reconnect never resends a mutation.**

  Source: Captured review, generation, discovery, origin and connection fences; Main exact guards. Evidence: Executed stale/mismatched/disconnect/discovery tests; disk ordering/lifetime tests authored.

- **A7: Lifecycle cleanup follows the frozen rules: exact accepted matched proof removes only its record; absent records remain until explicit retry or guarded owner release; definite refusal requires authoritative absence. Cancel/release cannot race an older delayed admission into replacement work. Cleanup persistence failure remains visibly uncertain and blocks dependent new review. Resolved entries do not return after supported full restart.**

  Source: Fresh matched acknowledgement or absent release; atomic removal before fresh review. Evidence: Executed conditional controller cleanup; disk old-proof/replacement/ordered-release cases authored.

- **A8: Malformed/truncated/oversized/unsupported journals, duplicate bindings and read/write/chmod/rename/removal failures fail visibly without reset, eviction or later overwrite of uncertain/corrupt state. Zero forward occurs when capture persistence is unsuccessful. Copy distinguishes a supported saved confirmation from uncertain persistence and does not promise power-loss survival. Unrelated valid chat/history remain usable where their existing boundaries permit.**

  Source: Bounded strict fatal UTF-8 parsing; file preservation and process uncertainty latch. Evidence: Disk malformed/unsupported/oversized/duplicate/temp-write and cleanup uncertainty cases authored.

- **A9: The #97 continuation journey closes a genuine attention check through existing stopped-proof/Action rules, separately reviews a fresh task/request identity with the original source and `retryOf`, confirms it, encounters an unknown admission reply and recovers that exact confirmation after full quit/reopen. No old uncertain effect is replayed, no slot is forcibly released, and the original attention evidence stays intact.**

  Source: Existing exact attention closure and separate continuation review retain source/retryOf through custody. Evidence: Modified real archived cross-conversation stopped-proof/continuation Electron journey authored.

- **A10: Independent pending confirmations for A and B retain their bindings without overwrite or cross-clearing; A's delayed ACK does not block B or ordinary chat recovery. Existing legacy/v2 chat-journal parsing, same-request retries, selection, drafts, Find/reading, pins/filter, task results, Inbox/routine controls and security assertions remain valid. Old task records and private protocol clients retain compatibility; old records without review proof are never falsely matched.**

  Source: Separate task/chat journals, per-origin order, unchanged old protocol/native formats. Evidence: Executed A/B controller checks; disk independence, real A/B/ordinary-chat and existing domain specs authored.

- **A11: Actual Electron exercises visible recovery controls with accessible names, Tab/Enter/Space, composition/229 guards, truthful status/error announcements and stable focus. Exact review text and actions remain usable at 760×560 and 900×700, light/dark, forced colors and reduced motion. Inspection alone performs no provider/tool call or permission mutation.**

  Source: Native labelled controls, inert exact text, guarded keyboard activation, focus/media/wrapping. Evidence: Static rendering plus real compact/theme/media/229 and Enter/Space Electron assertions authored.

- **A12: Default-discovered contract, custody/controller, connected native/private-transport tests and actual isolated Electron journeys demonstrate A1–A11. The final exact head passes complete local frozen-install/docs/typecheck/tests/smoke/build/bundle-check and the COMPLETE OrbStack/Linux/Xvfb actual Electron suite, followed by fresh independent Review of the full diff, connected implementation, every criterion and actual SHA/diff-bound logs. Missing mandatory evidence blocks acceptance.**

  Source: Desktop custody tests use the existing default discovery; evidence distinguishes unavailable suites. Evidence: pending_host/unrun: final exact-head dependency-backed checks, complete actual Electron suite and fresh independent Review. Coding handoff is ready_for_validation; Issue acceptance remains unverified.

