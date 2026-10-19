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
committed result. Skills & actions can reopen that same saved task context in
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
the saved route retains its final generation check immediately before opening. Loaded disconnected content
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
| A3 missing/malformed/reordered reads, unknown outcomes, remount/disconnect and no replay | destination-controller.test.ts, strict production-validator test, shared general-list guard; mounted action-destination-races.spec.ts/action-navigation.spec.ts and real Engine disconnection assertions | Controller and actual shared-schema/React tests pass in pnpm test; mounted Electron pending_host/unrun |
| A4 complete Electron/Engine quit/reopen, original saved destinations/result and durable outcomes | Four genuine Electron journeys use desktop.stop/launch, including applied outcomes from both recorded-reference routes; approved checkpoint seeded only after complete stop using existing supported seedApprovedAction; native reopened records/results/Inbox/outcome assertions | Native keyless reopen passes in pnpm test; full Electron/Engine journeys pending_host/unrun |
| A5 keyboard/Back/focus, compact/media, ordinary state and isolation preservation | Stable guarded controls, heading/launcher focus, owned Resume-detachment transfer; actual 760×560/900×700 light/dark/forced-colors/reduced-motion assertions; mounted held-notification and keyboard-authorization focus races plus the existing destination races; existing conversation/Find/filter/pin/custody/security suites retained | Routing/React/controller, typecheck/build and mounted JSX compilation pass; actual Electron/native-platform evidence pending_host/unrun |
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
