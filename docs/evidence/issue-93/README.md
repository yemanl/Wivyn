# Issue #93: active confirmed-routine history

Implementation snapshot; available evidence does not demonstrate full
runtime/Desktop acceptance. No independent-review pass is claimed.

## Delivered behavior and compatibility

The confirmed-routine area adds **Show only active routines**, initially unchecked.
The Engine filters current lifecycle status over saved catalog positions, preserving
order, requested read bounds and explicit empty-page continuation. It does not
fill pages or report a global count. Pending previews and modification drafts are
independent; confirmed exact lifecycle operations refresh current filters.

Strict private v11 `routine_page_filtered` reaches that reader through one fixed
`proactive.routinesFiltered` method and existing private worker. Input defaults
activeOnly=false / limit=16 (maximum 32). Main/preload enforce one argument,
sender/top-frame/app URL, schemas, correlation/kind, requested count/active
predicate and full 4,096-byte request / 4,000,000-byte reply UTF-8 envelopes.

The existing physical `catalog/routines/...` path, native manifest/key, rows and
all storage formats remain authoritative. New signed version-2 /
`routines-filtered` cursors bind filter/store/high-water/position/original
15-minute expiry and reject legacy/new misuse. Existing v7 routine pages and
proposal/occurrence cursor behavior remain supported. Empty reads are marker-free.
Mutable status and later membership behind a cursor can require first-page refresh.
Active lifecycle status does not guarantee execution readiness.

The page-only controller fences page/occurrence success and failure, filter
changes, mutation start/completion, direct saved-ID navigation and mounted
lifetimes. New filters clear incompatible content; same-view failure may retain
confirmed content with a stale warning. Saved-routine Inbox navigation clears the
filter, validates the direct UUID/conversation binding and reveals that target.
Disconnect retains confirmed content with a warning and disables live operations.
Filter state survives tabs and resets on remount/Renderer recreation. Original
mutation inputs, admission recovery, chat state and independent work retain their
existing ownership.

## A1–A9 source and regression map

All new `.test.ts` and `.spec.ts` files use existing default discovery. This
table maps regression source; supplied and local execution results appear below.

| Criterion | Connected implementation | Regression source |
| --- | --- | --- |
| A1: native labelled default-off checkbox; active/all lifecycle order; independent proposals | [RoutineCenter](../../../apps/renderer/src/features/routines/RoutineCenter.tsx), [panel](../../../apps/renderer/src/ProactivePanel.tsx), [Engine](../../../apps/engine/src/routines/service.ts) | [Static controls](../../../apps/renderer/src/features/routines/RoutineCenter.test.ts); Electron prefix and genuine chat/confirmation journeys |
| A2: saved-history filter, at most limit catalog positions, explicit empty next and page-only counts | [Scanner](../../../apps/engine/src/routines/storage.ts), [page controller](../../../apps/renderer/src/features/routines/page-controller.ts) | [Native](../../../apps/engine/src/routines/service.test.ts) creates 70 retained real confirmed/controlled records and instruments row/catalog reads at limits 1/16/32; Electron 34-routine prefix |
| A3: signed filter/store/high-water/position/expiry; legacy isolation; marker-free absence | Scanner and unchanged manifest key/native formats | Native cursor signatures, cross-store/filter/protocol, expiry/out-of-range, proposal/occurrence compatibility, corruption preservation and empty commit subscription |
| A4: reads only; exact lifecycle and uncertainty; first-page refresh; preview/editor preservation | Private read service, panel retained original closures, page controller | [Connected native production read](../../../apps/engine/src/proactive-integration.test.ts), [safe service](../../../apps/engine/src/routine-filter-service.test.ts), Electron owner Pause/Resume/End with same UUID/current revision and open editor; provider/task counters |
| A5: stale success/failure fences and direct later-page saved target | Page generation + associated occurrence lifetime, direct lookup + target reveal | [Asynchronous tests](../../../apps/renderer/src/features/routines/page-controller.test.ts): filter/read/navigation/mutation order, occurrence continuation, malformed bindings and disposal; Electron exact paused later-page Inbox target/viewport/selected-chat assertions |
| A6: loading/unavailable/confirmed empty/stale/disconnected content | Controlled presentation + independent read status | Static/asynchronous failure cases; Electron graceful Engine stop and disabled controls |
| A7: full Electron+Engine keyless reopen, same UUID/revision/status, default unchecked and fresh subset with no dispatch | Existing native persistence, ephemeral panel filter | Native graceful reopen and connected private keyless reopen; Electron full stop/relaunch of 34 future routines, exact saved records and provider/task counters |
| A8: keyboard/focus, polite announcements, compact media and retained chat/admission/work | Native checkbox/buttons, existing focus/media/IME guards, independent controllers | Electron keyboard Space/Enter/Refresh/continuation/lifecycle, 760×560/900×700, light/dark/forced colors/reduced motion, draft/Find/reading/title-filter/pins, held work and separate same-ID absent-admission recovery |
| A9: default-discovered contracts/native/service/controller/Electron plus full exact-head gates and review | Existing discovery and fixture unchanged | [Contracts](../../../packages/contracts/src/routine-filter.test.ts); all linked tests; [six actual Electron journeys](../../../tests/desktop/routine-active.spec.ts); existing [bridge allowlist/untrusted-window regression](../../../tests/desktop/desktop.spec.ts). Mandatory execution and fresh independent review remain unavailable here. |

The native module test's task port is the existing synthetic B adapter; it proves
routine scanning/storage and does not claim provider execution. The separate
connected production-Agent/message-port test uses the actual routine reader and
native stores. Electron journeys use the unchanged shared fixture, actual
utilityProcess/Pi Durable/SQLite and synthetic offline provider, with routines
created through existing private proposal/confirm/control services. Future once
schedules in 2099 cannot fire during these journeys. No Renderer rows or SQL are
manufactured, and no delayed-reply host fault API is added. Focused controller
promises exercise response ordering separately.

## Executed local commands

Environment: isolated Linux task snapshot, Node **v22.22.3**, no network,
node_modules, pnpm, TypeScript compiler, Electron or Docker.

- `node --test apps/renderer/src/transcript-find.test.mjs apps/renderer/src/conversation-filter.test.mjs`: **5 passed, 0 failed**. These existing pure checks protect connected chat matching; they do not run the new feature suites.
- `node --experimental-strip-types --check <file>`: exit 0 for the changed/new
  Contracts, Engine, Main/preload, routine page controller/tests and Desktop spec
  `.ts` files. Syntax stripping is not TypeScript typecheck, JSX validation,
  dependency-backed test execution or Electron evidence.
- `node scripts/check-docs.mjs`: **passed**, 97 Markdown files / 618 local links.

The full frozen install, `pnpm run docs`, `pnpm typecheck`, `pnpm test`,
`pnpm smoke`, `pnpm build`, `pnpm bundle-check` and complete `pnpm e2e:isolated`
suite could not run here. The controller owns exact-head evidence and a fresh
independent review; absence blocks acceptance, not authorization to weaken gates.
No complete supplied pass for this feature is available.

## Supplied validation and read-spy typing

The controller's run at `dc89e00b0c78a25b4db1abb14f0b80cb86530db0`
completed frozen dependency installation and passed documentation validation
(97 Markdown files / 618 local links). Contracts, Renderer and Web package
typechecks passed. Engine typechecking failed at `src/routines/service.test.ts`
with TS2367: the read-count spy compared a Task-family token type with the
Session-family `Documents` token. The run stopped before runtime tests and
Desktop-spec typechecking; it supplies no smoke/build/bundle/Electron result.

The spy now captures its overload arguments as `unknown[]`, because TypeScript's
`Parameters` utility extracts only the final overload of `Harness.snapshot`.
It retains the original overloaded method signature and forwards the exact
arguments to the real bound snapshot via `Reflect.apply`. Session-family token
identity still selects the counted reads. All row/catalog limit assertions,
real native fixture operations, high-water/reopen checks and test discovery are
preserved. This is a test-typing correction; no runtime or compiler-policy change
is involved.

For this correction, `node --experimental-strip-types --check apps/engine/src/routines/service.test.ts`
and `node scripts/check-docs.mjs` pass locally. Syntax stripping does not validate
overload types or execute the native regression. The corrected dependency-backed
typecheck, suites and actual Electron journeys cannot run here.


## Supplied validation and complete admission-recovery journey

At `339240c5ed9851362404ce5538aa240f6b1dae64`, supplied controller logs show
successful frozen installation, documentation validation (97 files / 618 links)
and all workspace package typechecks: Contracts, Engine, Renderer, Web and
Desktop. Desktop-spec typechecking failed with TS2304 on the undefined `snapshot`
in `routine-active.spec.ts`; runtime tests and Electron were not reached. The
previous Engine read-spy typing no longer fails in this supplied run.

The absent-admission regression now obtains each snapshot from the real private
bridge. After toggling/refreshing the routine filter, it compares journal bytes,
checks the exact retained payload, zero admitted turns and zero provider calls.
It then uses the unchanged fixture to fully stop Electron/Engine and relaunch,
checks the original restored message, explicitly activates **Retry admission**,
waits for the committed answer and fetches the authoritative snapshot. Assertions
require the original conversation/request UUID and message, exactly one answered
turn and exactly one provider call. This supplies the complete intended A8
recovery regression without changing the harness, discovery or product code.

For this correction,
`node --experimental-strip-types --check tests/desktop/routine-active.spec.ts`
and `node scripts/check-docs.mjs` pass locally. These checks do not establish a
corrected Desktop-spec compiler pass or execute this actual Electron journey;
dependencies, pnpm, TypeScript, Electron and Docker remain unavailable here.


## Supplied ordinary verification and interrupted Electron suite

The controller reports that validation at
`2658d3ead57d01f83794bfe4bd36f5f203a06686` passed ordinary verification
and completed 95 of the 100 isolated Electron cases before the former 20-minute
suite watchdog terminated execution. The supplied summary does not identify
which five cases remained; it cannot establish completion of every feature
journey or a complete Electron pass. A9 acceptance and fresh independent-review
evidence are not demonstrated.

Owner maintenance #94 / merged PR #95 has already integrated a 30-minute
full-suite execution budget into this source. The feature introduces no harness,
retry, timeout or assertion change in response to the interruption. Source
inspection confirms that the snapshot spy still captures and forwards all
native overload arguments, and the admission journey still fully stops/relaunches
Electron/Engine before explicitly retrying the original UUID/message and reading
the authoritative snapshot for its one-turn assertions.

Local rechecks pass: the two dependency-free transcript/title matcher files
(5 tests), syntax stripping of the native routine test and active-routine Desktop
spec, and documentation validation (97 Markdown files / 620 local links). They
provide no additional Electron or dependency-backed execution evidence.


## Supplied complete Electron run and ordered lifecycle assertions

The supplied validation excerpt for
`4ac2082ef0fab437e7a31e02bfba8f9727026df1` shows successful frozen
installation, **549 core/integration tests passed**, **21 script tests passed /
1 platform skip**, and successful smoke, production build and bundle checks.
The actual isolated Electron suite completed in 19.4 minutes with **99 passed /
1 failed**. All five other active-routine journeys passed: exact owner lifecycle
and retained editor, saved later-page Inbox target, full keyless restart,
keyboard/media/chat/running work/disconnect, and explicit same-ID admission
recovery. This run supplies no complete Electron acceptance or independent-review
pass.

The empty-prefix journey failed when `toContainText('ended; revision 2')`
received the 16-row locator, which requires an array expectation for list
matching. The final paused/active two-row page had the same latent problem.
The corrected journey uses ordered array expectations on both 16-ended-row
pages and the final paused/active pair, retaining the exact UUID/order checks
for each page. It checks every ended row, rather than narrowing to a single
representative. The explicit empty-page continuation, default-off checkbox,
keyboard/focus, malformed bridge inputs and provider/task counter assertions
remain. Product code, shared fixture, discovery, retries and timeouts are
unchanged.

Local validation of this correction:

- `node --experimental-strip-types --check tests/desktop/routine-active.spec.ts`:
  passed; syntax only, not TypeScript or Electron execution.
- `node scripts/check-docs.mjs`: passed, 97 Markdown files / 620 local links.

The corrected Electron journey cannot run here because dependencies, pnpm,
TypeScript, Electron and Docker are unavailable. The supplied 99/100 result
belongs to the earlier source and does not establish a pass for this correction.

## Limits

Native macOS IME/screen-reader/OS integration, Windows, packaged releases,
power-loss durability and large-history performance are not certified. Histories
retain current mutable lifecycle semantics, not a point-in-time status snapshot.
No new durable state/index, scheduling behavior, budget/permission authority,
provider/tool invocation, dependency, harness or policy change is included.


## PR #96 independent-review corrections (Issue #93)

The reviewed head `cd80f74bf50803f77ef708bc4fb720b4ecab2f92` passed
549 core/integration tests, 21 script tests with one platform skip, ordinary
verification and 100/100 isolated Electron cases. Fresh independent Review still
found A3/A5 defects; that source did not receive acceptance.

Occurrence continuations now compare per-routine request identity, captured
cursor and page generation for both success and failure. Successful retries clear
only the relevant routine's failure, retaining unrelated warnings. Regressions
reorder same-cursor requests in both directions and verify independent failure
recovery for two routines. Filtered reads now reject a supplied cursor before
scanning when no native manifest/signing key exists. Correctly shaped empty-key
HMAC tokens are rejected against two fresh native stores and through production
private dispatch, with zero commits and no routine manifest. Cursorless empty
reads and legacy traversal remain unchanged.

These corrections require fresh exact-head docs/typecheck/test/smoke/build/bundle
and complete isolated Electron validation, followed by a new independent Review.
The earlier 100/100 result is historical, not proof for the corrected source. No
retry limit, harness, permission, schedule, durable format or dependency changes
are part of this correction.
