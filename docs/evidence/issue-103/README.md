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
restores a connected enabled launcher (or source fallback) with preventScroll,
without overriding a deliberate focus move before restoration. Composition/229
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
connection and disposal fence success and failure. Loaded disconnected content
remains labelled last-confirmed and guarded. Reconnect requires explicit refresh.
Approved/executing results use bounded ordinary read polling for outcome freshness;
an approved record still requires a separate owner Resume to start stranded work.

No Engine product code, protocol operation/schema, native storage format, durable
journal, permission/accounting policy, dependency, manifest or trusted E2E input
changed. The Engine test extends existing native/public-private-boundary coverage.

## Acceptance evidence map

| Criterion | Implementation and authored regression evidence | Execution in this container |
| --- | --- | --- |
| A1 exact Inbox and both task entry points, B proposals with A selected, no navigation effects | Full binding wiring; saved-task/result handoff; callback regression in TaskHistory.test.ts; new native proactive integration; three genuine Electron journeys in action-destinations.spec.ts | Routing checks pass; React/native/Electron pending_host/unrun |
| A2 explicit exact denial/publication/resume, unrelated targets and existing safeguards | Shared Action session and captured tuple; genuine denial, publication and approved-unstarted resume Electron journeys; native multi-proposal/foreign-binding regression; existing Actions/attention suites retained | Controller checks pass; native/file/Electron pending_host/unrun |
| A3 missing/malformed/reordered reads, unknown outcomes, remount/disconnect and no replay | destination-controller.test.ts, strict production-validator test, shared general-list guard; mounted action-destination-races.spec.ts and real Engine disconnection assertions | Fourteen controller checks pass with validated DTO fixtures; schema/React/Electron pending_host/unrun |
| A4 complete Electron/Engine quit/reopen, original saved destinations/result and durable outcomes | Four genuine Electron journeys use desktop.stop/launch; approved checkpoint seeded only after complete stop using existing supported seedApprovedAction; native reopened records/results/Inbox/outcome assertions | Native and Electron pending_host/unrun |
| A5 keyboard/Back/focus, compact/media, ordinary state and isolation preservation | Stable guarded controls, heading/launcher focus, owned Resume-detachment transfer; actual 760×560/900×700 light/dark/forced-colors/reduced-motion assertions; mounted held-port races; existing conversation/Find/filter/pin/custody/security suites retained | Routing/controller checks pass; JSX/mounted/native-platform evidence pending_host/unrun |
| A6 default discovery, complete exact-head gates and independent Review | New tests use existing actions/tasks/Engine and tests/desktop discovery paths; no manifest/harness changes | Mandatory final commands, complete isolated Electron and fresh independent Review pending_host/unrun |

## Reproduction and local checks

There was no supplied previous failed Electron file or independent Review for
this issue (`review: null`, previousFailedE2EFiles empty). Initial source inspection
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
is authored separately and cannot run without dependencies. The tests cover exact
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

The container has no pnpm, installed dependencies, TypeScript, Electron or Docker;
network/dependency installation is unavailable. Frozen installation,
`pnpm run docs`, `pnpm typecheck`, `pnpm test`, `pnpm smoke`, `pnpm build`,
`pnpm bundle-check`, the COMPLETE `pnpm e2e:isolated` and fresh independent Review
are **pending_host/unrun** for this source. The host owns SHA/diff-bound command
logs, environment and synthetic screenshot/trace/JSON/HTML evidence. Focused
results are diagnostic only and cannot replace A6.

Affected Electron files: new `action-destinations.spec.ts` and
`action-destination-races.spec.ts`; related `capabilities.spec.ts`,
`proactive.spec.ts`, `execution.spec.ts`, `result-find.spec.ts`, attention/task
workspace races, task-confirmation/configuration and conversation preservation
suites. A rework controller first reruns any actually failing files, then the
complete suite and all mandatory gates at the same head.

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
