# T-13 / Issue #136: persistent pin sorting and legacy stylesheet retirement

## Scope and authority

Standing owner instruction is “允许所有改动. 不要为兼容而留下技术债”. Source
inspection found only idempotent read/set pin operations, so the requested
persistent order cannot be implemented solely in Renderer. Issue #136 explicitly
records the necessary additive Engine/IPC/DTO scope exception to the pool card;
all unrelated runtime, security, host-isolation and data boundaries remain.
Reorder uses the existing private pin port and native Session document, with one
atomic expected-revision/full-membership operation. No unpin/re-pin simulation,
client-authoritative storage or legacy compatibility layer is introduced.

The optional manualOrder literal-true marker is owner-selected ordering mode,
not an inferred ordering change. Until explicit reorder, registry order inside
both pin groups remains. Existing desired-state pin/unpin and idempotence stay.
After manual reorder, new pins append and unpin removes only its UUID. Hidden
filtered pins keep their slots. Old native documents/defaults remain marker-free.

## Library and presentation

Exact @dnd-kit/react@0.5.1 and @dnd-kit/dom@0.5.1 supply pointer/keyboard sensors,
sortable keyboard targeting, accessibility, feedback and public cancellation.
Nova Sidebar items and separate action buttons retain native selection semantics.
Application composition only binds actual IDs/state and captures revision/order.
OptimisticSortingPlugin is omitted so Engine confirmations alone reorder rows.
Source/filter/lock/composition changes cancel through public manager.actions.stop;
no synthetic cancellation events, private sensor access or new focus controller.

SDK Feedback CSS is copied from installed @dnd-kit/dom with literal template
interpolation only and bundled locally. Public registry removal of StyleInjector
keeps the original strict CSP; native behavior remains SDK-owned. No inline-style
policy exception or model capability is added. Main/preload sender, bounds,
correlation and operation checks remain. No fixture/runner or apps/web change.

style.css is deleted. Its used rules are owned by theme, shell, conversation,
feature surfaces, task-surfaces, WorkRow and presentation CSS. Shadowed geometry
is merged rather than copied as dead overrides. Owner-local CSS audit records
relocation/deletion and finds every retained selector class in production TS/TSX.
Public .assistant-message/.result-answer/.connection/.history-scroll/.memory-content
hooks remain. Existing pin E2E selection locators narrow to the original Nova
selection button because the new accessible grip is another button; original
assertions/timeouts and all-buttons-locked coverage remain.

## Acceptance map

| Criterion | Implementation and proof |
| --- | --- |
| A1 dnd-kit/keyboard | Pointer and keyboard sensors, sortable keyboard plugin, separate actual handles, Escape/IME229 and source-change cancellation. |
| A2 persistence | Atomic private reorder, complete member/revision validation, confirmed-only projection, explicit original retry and native restart coverage. |
| A3 CSS retirement | Deleted legacy file/import, merged overrides and component-owned rules, consumer palette checks and preserved public hooks. |
| A4 truthful Status/images | Actual source-bound native PNGs and STATUS are recorded when collected; no speed/pixel-identity claim. |
| A5 complete gates | Frozen/offline/type/unit/smoke/build/bundle and COMPLETE isolated actual Electron precede fresh independent current-head Review. |

## Verification

Working-tree full types pass; 1,039 core/integration and 33 host script tests pass.
Pin contract/native/controller tests cover atomic persistence, stale/member
rejection, idempotent reopen, no chat mutation and lost request/ACK reconciliation
without replay. Exact-head native verification and image inspection are recorded
here as collected, separately from these working-tree diagnostics. Production
graph has 112 external package names with zero duplicate versions.

Raw metadata/provenance, logs/reports and synthetic PNGs remain owner-local.
Native macOS IME/screen-reader/tray, Windows and packaging are unverified.
T-14 follows only after this task merges; loop stays paused.


The first focused native probe stopped before COMPLETE execution. Binding the
sortable source to the whole li let SDK accessibility mark the native list row as
a disabled button and made moved-source geometry win its own drop target. The
composition now uses the public sourceRef on the existing grip button and
targetRef on li: native selection/list semantics stay separate from drag state,
and the row remains the stationary drop target. The native test adds an explicit
listitem-role assertion; original selection/order/timeout assertions remain.


After source/target separation, actual pointer/keyboard/restart passes. The
source-change case detected a retained keyboard capture listener after public
manager stop, which swallowed the next activation. Thin sensor adapters expose
only SDK-protected cleanup, and cancellation performs that native cleanup before
public operation stop. No private fields or copied sensor event handling are used.
The grip reports aria-disabled during SDK dropping; native setup waits for that
ready state before starting another gesture. Its original dragging/order/focus
assertions and timeouts stay intact.


The first COMPLETE run finished 251/252. Its sole failure was the unchanged exact
preload-key assertion still expecting read/set, while the approved private port
now also exposes reorder. The assertion is updated to the exact three-method
set, retaining strict equality and every other sandbox/denied-boundary assertion.
The bridge case and pin journeys are rerun before a fresh COMPLETE execution.


## Completed source-bound verification

Product/test head `a720df61284a55d939eb69a9c99ab925a127005a` is based on merged T-12 `ccc3be2a9fa950f7cc6f655564ba16d09067689f`.
Frozen preparation/install, docs, full typecheck, 1,039 core/integration, 32 script passes/one existing Linux platform skip, smoke, build and bundle pass. Focused affected actual native journeys pass
9/9; COMPLETE isolated Electron passes 252/252, zero failures, retries or skips.
The production graph has 112 external package names and no duplicate versions.

Ten COMPLETE-run real PNGs cover confirmed order, forced colors/reduced motion,
keyless full reopen, filtered hidden slots and disconnected last-confirmed state
at both requested native window sizes 900×700 and 760×560. Actual renderer-image
sizes and excluded native chrome heights are retained individually in the index;
raw PNGs are unchanged. The parent inspected all five same-source focused sheets
and sampled the COMPLETE sheets. Scrollable compact sidebar contents remain
reachable and the capture targets/2px keyboard focus are asserted. No pixel-
identity or performance claim is made. Only synthetic data is used.

Owner-local state/manual-t13-evidence.json records exact source/spec/CLI/SDK/CSS/
PNG/diff hashes, actual reports/logs, ten images, five unscaled labelled sheets,
and historical failed probes separately from final acceptance. Final docs-only
delivery repeats frozen/offline gates and inherits this exact COMPLETE proof only
for docs/ Markdown changes. Fresh current-head independent Review and ordinary
SHA-bound merge remain gates in PR #137 and state/manual-t13-delivery.json.
Native macOS IME/screen-reader/tray, Windows and packaging remain unverified.
