# Issue #103: exact file-action destinations

Implementation and authored regressions are ready for host validation. This is
not an acceptance, full-suite or independent Review pass.

## Delivered path

A saved Inbox item is still submitted by item ID to Engine for reauthorization.
An Action target carries both its public conversation UUID and proposal UUID to
one Renderer destination. Routine proposals retain their distinct routing. A
committed result's reference carries that result's own conversation UUID and the
clicked recorded proposal UUID through TaskWorkspace, ProactivePanel,
ExecutionManager and the root. No selected-chat lookup, first-row fallback, path
or label decides the destination.

Explicit **Open task result** also retains the saved item's exact task binding.
The Tasks workspace obtains its independent full detail, then reads its exact
committed result only while that saved opening still owns the result navigation
lifetime. A newer explicit history selection retires it before any read can clear
the newer report; each accepted saved navigation establishes a fresh lifetime,
even when it repeats the same public task binding. Skills & actions can reopen that same saved task context in
this window, without selecting its ordinary chat. Its explicit **Return task
workspace to selected conversation** restores the ordinary task workspace. Saved
sources are labelled, and existing per-origin drafts/configurations/admission
custody retain their original owners. This is ephemeral navigation; a complete
restart requires reopening the saved Inbox item/result.

The exact Action destination reads only the existing conversation-scoped list
(maximum 128), validates all returned ActionResults using the shared schema and renderable
dates/consistent preview fields,
checks conversation membership, unique proposal IDs and the exact named member,
and checks immutable review identity across refreshes. Shared last-confirmed
status also prevents another view’s delayed read or stale callback from reviving
older consent controls. Missing, malformed,
foreign, duplicate, changed or unavailable replies never select a substitute.
The original ActionReview shows the public attribution and inert wrapped exact
preview, diff, workspace identity, expiry and authoritative status. Proposed text
precedes the longer safety/detail disclosures so the named preview is revealed.

Ordinary selected chat is independent. The source panel stays mounted, hidden and
inert during exact inspection; returning preserves its result Find, draft and
reading state. The destination gets deliberate initial heading focus. Back/Escape
restores a connected enabled launcher (or source fallback) with preventScroll after the source has rendered enabled controls,
without overriding deliberate focus movement during authorization or return. Composition/229
cannot invoke Escape or decision-button keyboard activation. Exact decision
controls remain mounted/focusable with guarded aria-disabled during waiting and
authoritative reconciliation. Removed Resume transfers owned focus to Refresh;
replies never focus another destination.

## Decisions, failures and recovery

Only explicit approve/deny/resume capture the displayed immutable public
conversation/proposal/digest tuple. The existing private v5 operations and Engine
single-claim publication/current-grant/expiry/target checks remain authoritative.
Opening or refreshing does not decide/resume, change Inbox flags, send to the
provider, close attention, submit a task or restore authority.

One window-only operation session is shared with the general Action list. It
retains original immutable identity and pending/unknown state independently of
view subscriptions. It invalidates pre-mutation reads, prevents overlapping
sends, retains a validated consent/outcome ACK separately from read freshness,
and reconciles using exact reads. Unknown replies plus failed reads remain
explicitly unknown and guarded. There is no retry closure or automatic mutation
replay on navigation, reconnect, panel remount or app restart. A new destination
clears obsolete content; destination/read generation, mutation version,
connection and disposal fence success and failure. Direct recorded-reference
navigation invalidates any pending saved-item navigation before root presentation;
the saved route retains its final generation check immediately before opening.
Explicit task result/detail selection also retires pending parent authorization
before the child read starts, so a late saved notification cannot install a new
task target and reset the result-navigation lifetime. Loaded disconnected content
remains labelled last-confirmed and guarded. Reconnect requires explicit refresh.
Approved/executing results use bounded ordinary read polling for outcome freshness;
an approved record still requires a separate owner Resume to start stranded work.

No Engine product code, protocol operation/schema, native storage format, durable
journal, permission/accounting policy, dependency, manifest or trusted E2E input
changed. The Engine test extends existing native/public-private-boundary coverage.

## Acceptance evidence map

| Criterion | Implementation and authored regression evidence | Execution in this container |
| --- | --- | --- |
| A1 exact Inbox and both task entry points, B proposals with A selected, no navigation effects | Full binding wiring; saved-task/result handoff; callback regression in TaskHistory.test.ts; new native proactive integration; three genuine Electron journeys in action-destinations.spec.ts | Routing, React callbacks and native tests pass in pnpm test; Electron pending_host/unrun |
| A2 explicit exact denial/publication/resume, unrelated targets and existing safeguards | Shared Action session and captured tuple; genuine denial, publication and approved-unstarted resume Electron journeys; native multi-proposal/foreign-binding regression; existing Actions/attention suites retained | Controller/React/native/file tests pass in pnpm test; Electron pending_host/unrun |
| A3 missing/malformed/reordered reads, unknown outcomes, remount/disconnect and no replay | destination-controller.test.ts, strict production-validator test, shared general-list guard; mounted action-destination-races.spec.ts/action-navigation.spec.ts/task-result-navigation.spec.ts/saved-result-notification.spec.ts/repeated-saved-result.spec.ts; dependency-aware repeated-saved-navigation.test.ts; disconnection.test.ts with the actual parent effect; native Engine disconnection assertions | Controller and actual shared-schema/React tests pass in pnpm test; mounted Electron pending_host/unrun |
| A4 complete Electron/Engine quit/reopen, original saved destinations/result and durable outcomes | Four genuine Electron journeys use desktop.stop/launch, including applied outcomes from both recorded-reference routes; approved checkpoint seeded only after complete stop using existing supported seedApprovedAction; native reopened records/results/Inbox/outcome assertions | Native keyless reopen passes in pnpm test; full Electron/Engine journeys pending_host/unrun |
| A5 keyboard/Back/focus, compact/media, ordinary state and isolation preservation | Stable guarded controls, heading/launcher focus, owned Resume-detachment transfer; actual 760×560/900×700 light/dark/forced-colors/reduced-motion assertions; mounted held-notification, keyboard-authorization, saved-detail and parent saved-result/source preservation races plus the existing destination races and repeated saved-item navigation with poll/draft preservation; native disconnect query/focus/reader probes; existing conversation/Find/filter/pin/custody/security suites retained | Routing/React/controller, typecheck/build and mounted JSX compilation pass; actual Electron/native-platform evidence pending_host/unrun |
| A6 default discovery, complete exact-head gates and independent Review | New tests use existing actions/tasks/Engine and tests/desktop discovery paths; no manifest/harness changes | Offline docs/typecheck/test/smoke/build/bundle checks pass; final host exact-head verification, complete isolated Electron and fresh independent Review pending_host/unrun |

## Reproduction and local checks

The initial coding phase had no supplied previous failed Electron file or
independent Review (`review: null`, previousFailedE2EFiles empty). The subsequent
compiler failure and corrected-source checks are recorded below. Initial source inspection
confirmed three dropped/inert callback bindings and the root selected-chat change.
Before implementation,
`node --experimental-strip-types --test apps/renderer/src/features/actions/destination.test.ts`
failed at the lost Inbox proposal binding. After implementation both connected
source-routing checks pass. They are supplemental wiring evidence; they do not
execute React or prove async behavior.

On Node **22.22.3**, **14 production-controller asynchronous tests and 2 routing
checks pass (16 total)**. The controller suite was executed from temporary copies
of its two files with only the local `.js` import suffix changed to `.ts` for Node
source execution. No contract implementation was substituted. These unit tests
inject already validated DTO fixtures; the actual shared Zod validator regression
was authored separately and initially unrun without dependencies; it now passes
in the full dependency-backed test command below. The tests cover exact
selection among duplicate paths, foreign/absent/duplicate/oversized lists,
reordered success/failure, mutation/read ordering, unknown-ACK and failed-read
retention, session/remount lifetime, connection fencing, immutable replacement,
malformed mutation identity, captured stale callbacks, cross-view read regression
and consent ACK versus freshness failure. Five existing dependency-free
transcript/title matching tests also pass (21 locally executed checks total).

Changed non-JSX `.ts` files and both new Desktop specs pass Node syntax stripping.
This does not compile JSX embedded inside the mounted spec or establish TypeScript
type safety. Documentation validation passes for 101 Markdown files and 679 local links;
the existing dependency-free matching checks are also recorded in STATUS. No React/native/Electron pass is
claimed from syntax, source assertions or controller fixture checks.

The initial coding snapshot had no pnpm, dependencies, TypeScript, Electron or
Docker. The current snapshot supplies frozen offline dependencies; actual checks
are recorded below. Fresh installation, final host exact-head verification, the
COMPLETE `pnpm e2e:isolated` and fresh independent Review remain
**pending_host/unrun**. The host owns SHA/diff-bound command
logs, environment and synthetic screenshot/trace/JSON/HTML evidence. Focused
results are diagnostic only and cannot replace A6.

Affected Electron files: new `action-destinations.spec.ts` and
`action-destination-races.spec.ts`; related `capabilities.spec.ts`,
`proactive.spec.ts`, `execution.spec.ts`, `result-find.spec.ts`, attention/task
workspace races, task-confirmation/configuration and conversation preservation
suites. A rework controller first reruns any actually failing files, then the
complete suite and all mandatory gates at the same head.

## Supplied compiler failure and corrected offline validation

Supplied controller validation at `a00f420681de12a577b0fec6a0c53df1949bf809`
passed frozen installation, documentation and every workspace package typecheck,
then stopped in Desktop-spec typechecking. The proposal helper called the
string-only `createConversation(UUID)` bridge with an object. The media size loop
also inferred variable-length arrays, making its dimensions possibly undefined
under strict indexed access. That failed run demonstrated no later tests, build,
smoke, bundle or Electron pass.

Local `pnpm exec tsc --noEmit -p tests/desktop/tsconfig.json` reproduced both
reported TS2345 errors before correction. The helper now passes its requested
public UUID string and asserts the returned conversation has exactly that UUID.
The existing 760×560 and 900×700 pairs are fixed tuples via `as const`, preserving
actual BrowserWindow resizing. Existing identity, preview, consent, unrelated-file,
viewport, keyboard, media and full restart assertions remain. The Desktop-spec
typecheck itself detects both original errors. No compiler setting, manifest,
test discovery, shared fixture, runner, timeout or product authority changed.

The corrected source was checked with the snapshot's preinstalled frozen
dependencies on Node 22.22.3 / pnpm 10.6.0:

| Command/check | Actual result |
| --- | --- |
| `pnpm run docs` | PASS: 101 Markdown files and 680 local links |
| `pnpm typecheck` | PASS: all workspace packages and Desktop specs |
| `pnpm test` | PASS: 654 core/integration tests; 24 script tests passed, one macOS-only skip |
| `pnpm build` | PASS: Contracts, Engine, Web, Renderer and Desktop |
| `pnpm smoke` | PASS: actual loopback API validation and safety assertions |
| `pnpm bundle-check` | PASS: frontend secret/runtime exclusions and production-host test-flag exclusions |
| Mounted Action race JSX | PASS: existing embedded stdin bundle compiled using the same esbuild options; no DOM/Electron execution |

The full test command executed the actual shared-schema validation, static React
callbacks, asynchronous controllers and real Harness/SQLite task → Action → saved
Inbox → exact denial/publication → keyless-reopen regression. The local logs are
`/tmp/issue103-rework-tests.log` and `/tmp/issue103-rework-build.log`; retention and
SHA/diff binding of final evidence belong to the host. This phase used the supplied
dependencies and did not perform a fresh installation. Documentation validation
passed after this evidence update and is also recorded in STATUS.

Docker and actual Electron are unavailable here. All five authored Electron cases,
the COMPLETE isolated suite and fresh independent Review remain
**pending_host/unrun**. No mounted Electron, desktop acceptance or independent
Review pass is claimed. The supplied failure occurred before Electron and lists
no previously failing Electron file. The directly affected file is
`tests/desktop/action-destinations.spec.ts`; related
`action-destination-races.spec.ts`, `capabilities.spec.ts`, `proactive.spec.ts`,
`execution.spec.ts` and `result-find.spec.ts` remain identified for host validation.
Focused diagnostics cannot replace the mandatory complete suite.

## Independent Review: saved navigation, source focus and resolved reference restart

Supplied independent Review at `e9a7cdb16596597499d2c7f59b85e8b1bd949f31`
returned REWORK despite successful supplied offline logs (654 core/integration,
24 script passes and one platform skip). It identified A3/A5 navigation/focus
bugs and a missing A4 resolved-outcome journey. Its concurrently running Electron
suite was not a finding, and no completed result from that run is supplied here.
The reviewed source did not receive acceptance.

Before correction, local extracted-production-function diagnostics reproduced
both reported defects: callbacks arrived as `[newer recorded reference, older
saved target]`, and root Back focused body once with zero fallback focus calls.
These diagnostics modeled read/focus removal; they were not mounted evidence.

Direct result Action requests now invalidate the panel navigation generation and
its saved-item selection before opening root presentation. Delayed saved success
and failure relinquish that destination. The final saved Action generation check
still occurs immediately before onAction. An independent unit regression executes
the actual production panel handlers and real Inbox selection controller, with a
held read, for late success, late failure and the unchanged authorized saved path.
Routine/result discriminants and all authorization and obsolete-content clearing
remain intact.

Inbox captures its source before selecting/clearing detail or awaiting private
authorization. Root presentation uses the shared useActionNavigation hook and
receives that captured source. Return resolves the remounted Open for the exact
saved item, or an enabled visible fallback; body, documentElement, hidden/inert,
disabled and non-focusable elements cannot suppress fallback. Layout effects wait
for the source/failed-read controls to render enabled. Deliberate movement during
authorization retires automatic heading/failure focus, including after blur; an
explicit Back can restore the owner's preferred control. Generation, disconnect
and unmount dispose obsolete focus requests. Four default-discovered source-focus
unit tests model these lifetimes without claiming browser behavior.

Three supplemental `tests/desktop/action-navigation.spec.ts` journeys mount the
production ProactivePanel, root navigation hook and ActionDestination. Controlled
public clients hold a notification/saved-item read while a newer mounted task
reference opens, then release the old read and assert unchanged newer preview and
focus with zero mutations/provider dispatch. Held keyboard Enter/Space Open tests
assert obsolete detail removal, remounted source focus on Back/Escape, enabled
fallback after failure and deliberate focus movement through success/failure/blur.
The production client and platform read remain defaults; injected React ports are
internal test composition, with no bridge, fault API or trusted fixture change.
These tests are authored and compiled, but actual mounted execution is unrun here.

Both genuine recorded-reference journeys in action-destinations.spec.ts now
explicitly approve the named native proposal before full Electron/Engine shutdown.
After keyless relaunch they reopen the original saved result and clicked reference,
assert the same public pair, immutable preview and authoritative applied status,
compare file bytes/inode/mtime and unrelated proposal/file state, and require zero
new decision/resume IPC requests. A spec-local counter forwards the existing exact
private handlers without changing validation/authority; it never withholds or
fabricates a reply. Approved-but-unstarted Inbox recovery remains separate and
unchanged. Eight Electron feature cases are now authored: four native journeys,
one existing destination-race journey and three new panel/root navigation journeys.
All eight remain pending_host/unrun in this coding phase.

Corrected-source checks with the preinstalled frozen dependencies:

| Check | Actual result |
| --- | --- |
| Pre-fix extracted production diagnostics | Both reported navigation/focus assertions failed as expected |
| `pnpm run docs` | PASS: 101 Markdown files and 682 local links |
| New handler/source-focus regressions | 7 passed with production functions/controllers and modeled focus events |
| `pnpm typecheck` | PASS: all packages and Desktop specs |
| `pnpm test` | PASS: 661 core/integration tests; 24 script passes, one macOS-only skip |
| `pnpm build` | PASS: every workspace build, including actual Renderer/host bundles |
| `pnpm smoke` / `pnpm bundle-check` | PASS (recorded after the final build) |
| Embedded JSX bundles | Both controlled Action specs compile with their existing esbuild options; no DOM/Electron execution |

Local full-test/build logs are `/tmp/issue103-review-tests.log` and
`/tmp/issue103-review-build.log`. Documentation counts are recorded in STATUS after
validation. Fresh installation, exact-head host verification, the COMPLETE
isolated Electron suite and fresh independent Review remain **pending_host/unrun**.
Relevant files are action-navigation.spec.ts, action-destinations.spec.ts and
related action-destination-races.spec.ts, proactive.spec.ts, execution.spec.ts,
capabilities.spec.ts and result-find.spec.ts. No previous failing Electron file is
listed in the supplied Issue. Focused diagnostics never replace the full suite.

The supplied Review also notes an offline exit-code metadata discrepancy with its
attached successful verification log. The controller owns reconciliation of that
historical reporting; it justifies no product change. This phase reports only its
actual command results and does not infer a completed concurrent Electron pass.

## Independent Review: saved-task result opening lifetime

Supplied Review at `cf4fa74c2c10fc3d9e658a3b2d2230f09f3109ef` confirms the
previous three corrections and reports successful offline commands (661
core/integration tests, 24 script passes and one skip). It returns REWORK for one
additional A3/A5 ordering defect: late saved T1 detail could start an automatic
result lookup after explicit T2 selection, clearing/replacing T2 and its Find and
Action launcher while the source remained mounted behind exact review. No final
concurrent Electron result is supplied; that pending run is not a finding or a
corrected-source pass.

Before the correction, the new default-discovered result-navigation.test.ts ran
the actual production TaskWorkspace effects/history callback with the real
createTaskDetail/createResultLookup controllers. **Three tests failed and two
passed**. Late T1 detail replaced T2 with T1 on success and erased T2 on failure.
This reproduced the reported distinction: ordinary stale-response epochs could
not reject a new read initiated later by an older detail request.

Saved-target automatic opening now captures the result lookup's current navigation
lifetime. The captured opening can be used once only while that generation remains
current. Explicit load or invalidation expires it synchronously, so late old detail
cannot initiate another read, emit loading/null or unmount the newer result. A
new saved-target navigation invalidates the old lifetime and captures a fresh one,
preserving deliberate new destinations. Already-started automatic reads keep the
existing stale-success/failure fences. No timeout, replay, Engine, transport,
permission or storage behavior changed.

All **five** new default-discovered ordering tests pass. They exercise late detail
with successful/failing old-result backends, already-started automatic success and
failure, and a deliberately changed saved target opening its own result exactly
once. Assertions require no extra result read or state emission after supersession.
These are actual production controllers/effects with modeled commits, not mounted
React or native persistence evidence.

Two supplemental tests in `tests/desktop/task-result-navigation.spec.ts` mount the
production TaskWorkspace, ActionDestination and root navigation hook with held
public task-detail reads. The owner explicitly opens T2, searches and scrolls its
report, then opens its recorded Action. Releasing T1 detail offers either a
successful or failing old-result backend. Both tests require no T1 result request,
the unchanged T2 Action/focus, and Back preserving the exact report, Find query,
active occurrence, reading offset and same launcher element/focus. They also
require zero mutations/provider calls, unchanged ordinary selection, and a later
intentional T3 saved destination opening its own report. No shared fixture,
runner/configuration, dependency or production fault API changes are included.

Ten Issue #103 Electron cases are now authored: four native journeys and six
supplemental mounted cases across the existing destination/navigation specs and
the two new saved-result cases. All ten remain **pending_host/unrun** in this Coding
phase. The new JSX bundle compiles using its existing esbuild options, which is
not DOM/Electron execution or acceptance.

Current corrected-source checks with supplied frozen offline dependencies:

| Check | Actual result |
| --- | --- |
| `pnpm run docs` | PASS: 101 Markdown files and 684 local links |
| Targeted result-navigation/result-lookup/routing tests | PASS: 10 tests, including all five new ordering regressions |
| `pnpm typecheck` | PASS: workspace packages and Desktop specs |
| `pnpm test` | PASS: 666 core/integration tests; 24 script passes, one macOS-only skip |
| `pnpm build` | PASS: all workspace builds |
| `pnpm smoke` / `pnpm bundle-check` | PASS |
| Three mounted Action/result JSX bundles | PASS: compiled; no DOM/Electron execution |

Documentation validation counts are recorded in STATUS after this update. Local
logs are `/tmp/issue103-result-before.log`, `/tmp/issue103-result-tests.log` and
`/tmp/issue103-result-build.log`. The host owns final SHA/diff-bound retention,
fresh installation and exact-head full verification, the COMPLETE isolated
Electron suite and fresh independent Review; these remain **pending_host/unrun**.
No prior failing Electron file is listed. Affected files for host validation are
task-result-navigation.spec.ts, action-navigation.spec.ts,
action-destination-races.spec.ts, action-destinations.spec.ts and related
result-find.spec.ts, proactive.spec.ts, execution.spec.ts and task workspace races.
Focused diagnostics cannot replace the complete final suite.

Review's reported metadata/PR-head discrepancies remain controller-owned evidence
reconciliation. They justify no product changes, and this phase infers no completed
concurrent Electron result or fresh independent Review pass.

## Independent Review: parent saved-result authorization lifetime

Supplied Review at `42819968ded99dee48b3d7c2ace27455af4b4691` confirms the
previous detail-level and earlier corrections, and reports successful offline
commands (666 core/integration tests, 24 script passes and one skip). It returns
REWORK for an earlier handoff: while Tasks showed saved target T0, held notification
authorization for T1 could set taskTarget after explicit T2 result selection. That
created a fresh child result generation, replacing or clearing T2 before its Action
opened. No completed concurrent Electron result is supplied or inferred here.

Before correction, eight default-discovered connected regressions executed the
production ProactivePanel navigation handler, TaskWorkspace result callback/effects
and real Inbox/detail/result controllers. **Six failed and two passed**. The held
older destination was applied at item lookup, initial selection-result lookup and
final result authorization, with both successful and failing downstream backends.
The fixture committed that accepted target through the real child controllers,
reproducing the reported parent-to-child navigation gap.

Explicit task navigation now notifies the existing parent fence synchronously,
before its detail/result read. One shared retirement function advances the panel
generation, invalidates pending saved selection, and disposes obsolete navigation/
focus requests. Direct Action references, task detail/result selection, tab changes
and explicit Inbox selection use this handoff. Saved navigation tracks its current
pending version through all authorization awaits, including the final result check;
the existing final generation check still precedes taskTarget application. A
later genuine saved navigation captures a new version and remains supported.
Retirement leaves idle confirmed Inbox content intact when no saved handoff is
pending. No mutation, authority, IPC format, retention or scheduling behavior changes.

All **nine** connected regressions now pass, including the six previously failing
cases, later saved navigation, confirmed idle Inbox preservation and explicit task
detail navigation. These execute actual production callbacks/controllers with
modeled React commits; they do not claim mounted or native persistence evidence.

Two supplemental cases in `tests/desktop/saved-result-notification.spec.ts` mount
the production ProactivePanel, TaskWorkspace, root navigation hook and Action review.
Both keep T0 mounted and hold older T1 notifications at item and final-result
authorization while the owner selects/searches/scrolls T2. They offer successful
or failing downstream T1 backends and require no superseded target application or
additional T1 source read. They assert T2's report, Find query/occurrence, reader
position, existing launcher and focus before opening its Action, then exact T2
review and Back preservation. They also check zero mutations/provider dispatch,
unchanged ordinary selection and a genuinely later T3 notification opening its
own saved result. Already-issued authorization reads may settle, but cannot apply
or start a superseded source read. The shared fixture/runner/configuration is unchanged.

Twelve feature Electron cases are now authored (four genuine native/restart and
eight supplemental mounted cases). All twelve remain **pending_host/unrun** here.
The four embedded mounted JSX bundles compile; compilation does not execute DOM,
Electron, private IPC or native behavior.

Current corrected-source checks using the supplied frozen offline dependencies:

| Check | Actual result |
| --- | --- |
| `pnpm run docs` | PASS: 101 Markdown files and 686 local links |
| New connected parent/child navigation regressions | PASS: all 9 |
| `pnpm typecheck` | PASS: every package and Desktop specs |
| `pnpm test` | PASS: 675 core/integration tests; 24 script passes, one macOS-only skip |
| `pnpm build` | PASS: all workspace builds |
| `pnpm smoke` / `pnpm bundle-check` | PASS |
| Four mounted JSX bundles | PASS: compiled; no DOM/Electron execution |

Documentation counts are recorded in STATUS after validation. Local diagnostic
logs are `/tmp/issue103-notification-before.log`,
`/tmp/issue103-notification-tests.log` and `/tmp/issue103-notification-build.log`.
Fresh installation, final SHA/diff-bound host verification, the COMPLETE isolated
Electron suite and fresh independent Review remain **pending_host/unrun**. No prior
failing Electron file is listed in the Issue. Affected files are
saved-result-notification.spec.ts, task-result-navigation.spec.ts,
action-navigation.spec.ts, action-destination-races.spec.ts,
action-destinations.spec.ts and related result-find/proactive/execution/capabilities
and task-workspace suites. Focused diagnostics cannot satisfy the final full gate.

Review's evidence metadata/PR-head discrepancies remain controller-owned reporting
reconciliation. They justify no product changes, and no pending concurrent Electron
run is treated as a failure or a pass for this correction.

## Independent Review: repeated saved-task navigation

Supplied Review at `eac399ddbd39c278730b5c732b1b03522db1f91a` confirms the
previous authorization ordering, focus and restart corrections. It reports
successful offline verification (675 core/integration tests, 24 script passes and
one skip), then returns REWORK for a later accepted navigation: saved T1 → explicit
T2 result → genuinely later original saved T1. Since the child effects depended
only on unchanged task IDs, T2 remained displayed and T1 was never reread. Its
concurrent Electron run has no supplied final result and is not a finding.

Two new default-discovered `repeated-saved-navigation.test.ts` cases reproduced
this before correction: both failed, with only one detail read instead of two.
They execute the production parent navigation and prop handoff, actual child
callbacks/effect bodies/dependency arrays, and real Inbox/detail/result
controllers. Dependency-aware modeled commits distinguish a newly accepted
same-task request from unrelated rerenders with new binding objects. This is
supplemental ordering evidence, not mounted React execution.

ProactivePanel now passes a separate renderer-only accepted-navigation token to
TaskWorkspace. It updates only when saved attention/result authorization actually
applies a target. A repeated public pair therefore initiates a fresh full-detail
selection and result-opening lifetime, clearing the obsolete report. Ordinary
polls and explicit history selection do not advance this token. Existing pending
authorization retirement and final generation checks remain in place. The token
also retires obsolete continuation focus requests without discarding confirmed
admission reviews. No public binding, IPC payload, durable format, Engine behavior
or consent changes.

Automatic opening additionally checks that its rendered detail snapshot is still
the controller's current snapshot. Earlier effects in that same commit may have
started a new selection of the same public task; its previous ready detail must
not start the new result read. Observing the full detail state object ensures
fresh ready replies still open when the DTO object is reused. Both regressions
hold the fresh detail, require no early result read, then return the identical
cached DTO object. Success rereads T1 and its original recorded Action; failure
shows unavailable with no retained T2 report. Repeated unrelated commits produce
no extra loading/null emissions or result reads. Earlier stale-authorization and
result-opening regressions continue to pass.

Two supplemental `tests/desktop/repeated-saved-result.spec.ts` cases mount the
production panel, workspace, root Action navigation and destination. They open
T1 through Inbox, explicitly load/search/scroll T2, and wait for actual history
and parent platform polls to verify retained query/focus/reading and no new source
read. A later notification for the original saved T1 must be accepted, start a
fresh exact detail read and clear T2 while it waits. After release, success shows
T1 and keyboard-opens T1's recorded Action, then Back returns focus to that
reference; failure shows the fixed unavailable message with no old report. Both
preserve the same task-draft input element/value, ordinary chat selection and
zero mutation/provider counts. Summary polling may supersede a held detail read;
the test releases all held reads and still requires one exact fresh source read.
The trusted fixture and all native/restart journeys are unchanged.

Fourteen feature Electron cases are now authored: four genuine native/restart
journeys and ten supplemental mounted cases. All fourteen remain
**pending_host/unrun** in this Coding container.

Current checks using preinstalled frozen offline dependencies:

| Check | Actual result |
| --- | --- |
| New dependency-aware regressions before correction | FAIL as expected: 0 passed, 2 failed (missing fresh detail read) |
| Targeted repeated/result/parent-navigation tests after correction | PASS: 16 tests; final prop-handoff refinement also passes both repeated cases |
| `pnpm typecheck` | PASS: all packages and Desktop specs |
| `pnpm test` | PASS: 677 core/integration tests; 24 script passes, one macOS-only skip |
| `pnpm build` | PASS: all workspace builds |
| `pnpm smoke` / `pnpm bundle-check` | PASS |
| Five mounted JSX bundles | PASS: compiled only, no DOM/Electron execution |

Documentation counts are recorded in STATUS after `pnpm run docs`. Logs are
`/tmp/issue103-repeat-before.log`, `/tmp/issue103-repeat-typecheck.log`,
`/tmp/issue103-repeat-tests.log` and `/tmp/issue103-repeat-build.log`. Fresh
installation, final exact-head SHA/diff-bound host verification, the COMPLETE
isolated Electron suite and fresh independent Review are **pending_host/unrun**.
No previous failing Electron file is listed. Directly affected host files are
repeated-saved-result.spec.ts, saved-result-notification.spec.ts and
task-result-navigation.spec.ts; also retain action-navigation.spec.ts,
action-destination-races.spec.ts, action-destinations.spec.ts and related
result-find/proactive/execution/capabilities/task-workspace/custody suites.
Focused results cannot satisfy the final full gate. Review's metadata/PR-head
discrepancy remains controller-owned reporting reconciliation, with no product
change justified or inferred concurrent Electron pass.

## Supplied Electron failures: disconnected Inbox retention and guarded Refresh

Supplied validation at `81f537a02ad724e84f028b839c8adad0beee830d` passed frozen
installation and all offline gates (677 core/integration tests, 24 script passes,
one platform skip, docs 101 files/688 links). Its complete isolated Electron run
finished **150/153 passed, 3 failed**. All four genuine Issue #103 native/restart
journeys passed, as did the held-authorization, saved-detail, parent notification
and repeated-saved-result cases. These are historical results for that head,
not acceptance evidence for this corrected source.

Failures and corrections:

- `action-destination-races.spec.ts:69` attempted an ordinary Playwright click on
  an intentionally aria-disabled offline Refresh button. Playwright correctly
  waited for enablement and timed out. The corrected journey asserts disabled
  state, focuses the retained button and presses Enter; it requires unchanged
  read/write counters and retained focus before explicit reconnect/refresh.
  This tests the existing handler guard without waiting for enablement or changing
  product eligibility. Actual timeout reproduction/corrected execution is
  unavailable here; the supplied trace log identifies the disabled control.
- `inbox-unread.spec.ts:149` lost the loaded answer after Engine disconnect.
- `result-find.spec.ts:200` lost the loaded Find field after Engine disconnect.
  Both native failures share the parent disconnect effect's unconditional selected
  result invalidation. It replaced confirmed ready content with idle/null while
  already displaying the truthful disconnected warning.

Five new default-discovered `features/inbox/disconnection.test.ts` cases execute
that actual production connection effect with real Inbox/result controllers.
All **five failed before correction**. The loaded case reproduced replacement of
the exact confirmed state, and the held item/result cases showed unresolved reads
left as idle rather than unavailable. After correction all six pass, including
late success/failure fences, no restoration of a report cleared by a newer
selection, unchanged publication/selection counts, disabled static Inbox controls,
no disconnect/reconnect reads and supported explicit fresh selection. A sixth
case also requires saved approval/routine/attention metadata to remain idle with
no invented unavailable-report message; it caught that edge case during Coding
(five passes, one failure) before correction. These are
controller/effect/static-render checks, not mounted Find or Electron evidence.

The selected result lookup now supports suspension: advance its read generation,
retain the current ready state without publishing a replacement, and mark
unresolved content unavailable. The Inbox selection advances its own authorization
generation as well. ProactivePanel uses suspension on disconnect; unmount and
new-target navigation still invalidate/clear. Navigation generations, page-read
fences and source-focus disposal remain intact. The existing warning labels
retained content stale and existing live controls remain disabled. Non-result updates keep their idle report state. No automatic
read, mutation replay, new authority, transport or durable format is introduced.

Both failed native report journeys retain all existing assertions and now add
an actual query-element marker, exact query/focus and reader-offset checks before
any further offline search. This detects replacement/remount or scroll/focus theft
in addition to answer loss. Ordinary chat/provider assertions remain. Shared
fixtures, runner/configuration, timeouts and retry policies are unchanged.

Current corrected-source checks with supplied preinstalled frozen dependencies:

| Check | Actual result |
| --- | --- |
| New parent-disconnection regressions before correction | FAIL as expected: 0 passed, 5 failed |
| Focused Inbox/result/Action controller checks | PASS: 26 tests |
| `pnpm typecheck` | PASS: every package and Desktop specs |
| `pnpm test` | PASS: 683 core/integration tests; 24 script passes, one macOS-only skip |
| `pnpm build` | PASS: all workspace builds |
| `pnpm smoke` / `pnpm bundle-check` | PASS |
| Five mounted JSX bundles | PASS: compiled only; no DOM/Electron execution |

`pnpm run docs` counts are recorded in STATUS after validation. Local logs are
`/tmp/issue103-disconnect-before.log`, `/tmp/issue103-disconnect-typecheck.log`,
`/tmp/issue103-disconnect-tests.log` and `/tmp/issue103-disconnect-build.log`.
The metadata-edge reproduction is `/tmp/issue103-disconnect-metadata-before.log`;
focused corrected results are `/tmp/issue103-disconnect-focused.log`.
The supplied previous-failure list is exactly action-destination-races.spec.ts,
inbox-unread.spec.ts and result-find.spec.ts. Those three corrected-source files
are **pending_host/unrun**; the controller reruns them first, then requires the
COMPLETE isolated suite at the same head and fresh independent Review. Related
files include action-destinations.spec.ts, action-navigation.spec.ts,
saved-result-notification.spec.ts, repeated-saved-result.spec.ts,
task-result-navigation.spec.ts and proactive/execution/capabilities/task-workspace
and custody suites. Current fresh installation and final SHA/diff-bound host
verification also remain pending_host/unrun. Focused passes and historical 150/153
results cannot satisfy A6.

## Historical baseline and limits

The assigned Issue records #101 closed and PR #102 merged at
`1451af8289eda63ff7799d88405e84d8f2e5b656`, with a supplied historical 139-case
Electron summary at `ecc0fc427f89f7750d79fa3d914d9b5f4550372e`. Earlier #101
implementation-time pending-validation entries in STATUS are historical. Those
logs were not independently inspected in this container and prove nothing about
this diff.

Existing 128-proposal retention, cooperative stable-workspace assumptions,
private unencrypted history, sticky HTTP privacy, Engine-only SQLite and stale
lock/corrupt-state preservation remain. No power-loss, exactly-once-effect,
hostile-filesystem or native OS accessibility/IME certification is claimed.
