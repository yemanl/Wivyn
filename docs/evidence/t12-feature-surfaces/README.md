# T-12 / Issue #134: shared desktop feature surfaces

The existing Memories, Skills & actions, local instruction/source inspectors,
MCP manager and Desktop background settings compose Nova Item, WorkRow, Button,
Input, Textarea, NativeSelect and Switch. Structures, copy, exact identities,
mutation/read controllers, recovery and focus lifetimes remain authoritative.
No Engine/IPC/DTO, host, apps/web or trusted fixture/runner change is intended.

## Composition and provenance

Pinned CLI `pnpm dlx shadcn@4.22.1 add switch native-select -c apps/renderer --yes`
generated the two new Nova sources without a manifest or lockfile change:
<https://ui.shadcn.com/r/styles/radix-nova/switch.json> and
<https://ui.shadcn.com/r/styles/radix-nova/native-select.json>.
Existing Item/WorkRow and form primitives are reused. All domain callbacks remain
in their current components. Automatic Memory retains its switch role/name and
confirmed Engine state; its unchanged guarded toggle owns the asynchronous write.

The handwritten page compositions connect those primitives to actual data. Native
checkbox inputs retain their checked-value/event contract, label activation and
keyboard semantics; native details retain disclosure and schema inspection. They
are platform controls inside library rows, not competing custom widgets. Nova's
NativeSelect keeps real select/options and required/form behavior. Switch geometry
is square-cornered through shared canonical theme rules, without changing its
library structure, event handling or accessibility.

`feature-surfaces.css` supplies shared opaque surfaces, controls, definition lists,
focus and bounded readers, replacing memory-ui.css and mcp.css. Existing reading
and scroll owners remain. Memory text uses 15px/1.75, ivory for user authority and
pale wisteria for automatic authority; source/origin and Maintained by text remain
unchanged, including owner-maintained automatic-origin records. Fields and full
identities wrap without hiding controls or metadata. No fictitious page or setting
is added. The existing shell/titlebar and local-history/provider disclosure remain.

## Acceptance map

| Criterion | Evidence |
| --- | --- |
| A1 shared components | Native list WorkRow/Item and Item article/div/section composition; Nova form controls, actual Switch and retained native disclosures/checkboxes. |
| A2 preserved flows/copy | Existing CRUD, source/instruction, capability, MCP and resident-setting suites remain mandatory; original guards, immutable identities, callbacks and control order remain. |
| A3 authority colors | Actual learned and owner records in the added native journey assert canonical colors and shared reading typography; existing authority/provenance and owner edits remain truthful. |
| A4 stylesheet removal | Two legacy files/imports and their obsolete SSR stubs are removed; theme checks and source-hash capture inventory follow the replacement files with their assertions retained. |
| A5 full native gates | Complete actual isolated Electron plus frozen/offline gates and independent current-head Review are required. Added native captures span memories/editor/sources/switch, Skills/instructions, MCP schema/tool and desktop settings at both supported sizes, including forced colors/reduced motion. |

## Verification

Working-tree renderer/desktop-test typechecks, theme checks and all 17 affected
memory/MCP/Inbox SSR regressions passed. These diagnostics do not establish
exact-head acceptance. Current frozen/offline, focused/full actual Electron,
source-bound PNG inspection and independent Review are recorded here as collected
and bound to owner-local evidence plus the PR disposition.

Native macOS IME/screen-reader/tray, Windows and packaging remain unverified.
T-13 and T-14 follow only after this task merges; the loop remains paused.

The first focused capture attempt stopped before complete Electron validation:
subpixel scrolling left the editor and instruction-reader border less than one
pixel outside their scroll viewport. The capture setup now uses the established
8px inset and keeps its 100%-visible assertion. The historical public-interface
comparison records all actual CSS files through the standard Node glob API, so
its source inventory continues to work before and after stylesheet deletion.
No product behavior or assertion/timeout is changed by these capture corrections.


The first complete native run passed 249/250 and detected a real focus-visibility
regression in the unchanged Skill keyboard/media journey: native focus reveal
rounded the enlarged Close button to an integer scroll offset, clipping about
0.4px of its border at the panel edge. Shared native scroll padding/margins now
reserve 8px for the focused control and outline, without adding JavaScript scroll
ownership or touching the assertion/timeout. New-head affected and complete
verification, rather than the failed head, must establish acceptance.


## Completed source-bound host verification

Product/test head `cf3b80a16aec8a9da7f834a0b591456e2d2c3ae6` is based on merged T-11 `9207f781013f97180d14e076adfaf82f7c054ee1`.
Frozen preparation, docs, full typecheck, 1,035 core/integration tests, 31 script
passes/one existing Linux platform skip, smoke, build and bundle checks pass.
Affected Skill and feature native journeys pass 7/7. COMPLETE actual isolated Electron passes
250/250, zero failures, retries or skips. The unchanged renderer production graph
has 105 external package names and no duplicate versions.

The complete run records 24 real PNGs over twelve states at requested native
window sizes 900×700 and 760×560. Their actual renderer images are 900×673 and
760×533; native window chrome is excluded by page.screenshot. Focused and
supplemental runs can exclude different chrome, so actual image dimensions and
requested window dimensions are both retained, without cropping/resizing raw PNGs.
The parent inspected all twelve same-source focused contact sheets. Initial MCP
schema/tool images showed bounded details but omitted server/tool headings, so
four additional overview PNGs are collected in a separately bound test-only
overlay `fe80a2ba7202e931acd8c93ec4791d1b7dba8402`, based on that exact product head. Only the capture spec
changes; two native journeys pass with the same runtime source and trusted runner.
The server overview retains the actual reported connection state; the enabled
overview shows connected server, exact tool, inert description, review disclosure
and Disable tool. Supplemental images do not replace complete-suite acceptance.

Owner-local `state/manual-t12-evidence.json` records actual logs/reports, all source,
registry/CLI/spec/PNG hashes, source scope, 28 raw images and fourteen unscaled
labelled contact sheets. Default and supplemental capture identities are separate;
no before/after performance or pixel-identity claim is made. The configured CLI
omits the client directive for Vite and substitutes Lucide for the registry icon
placeholder; source behavior remains generated and those exact diffs are retained.
The root titlebar is unchanged and outside capture. Only synthetic data is used.

Final documentation-only delivery repeats frozen/offline gates and may inherit
this exact complete Electron proof for changes under docs/. Fresh current-head
independent Review and ordinary SHA-bound merge remain gates, recorded in PR #135
and `state/manual-t12-delivery.json`. Native platform certification limits remain.
