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
