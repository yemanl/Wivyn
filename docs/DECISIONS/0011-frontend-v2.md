# ADR-0011: Frontend v2, a full renderer rewrite on a fixed stack

Status: owner decision, 2026-10-23. Tracked in Linear (WIVYN-1, WIVYN-3). Extends the [redesign baseline](../design/README.md); keeps Electron ([ADR-0006](0006-electron-desktop-e2e.md)) and lean verification ([ADR-0010](0010-lean-verification.md)).

## Context

Two rounds of rebuilding `apps/renderer` left it still unattractive and hard to change. The libraries were not the problem. The code around them was: registry components were imported in bulk, generated source and hand-written state code grew large, and styles were layered over components from outside. Tauri was considered as a host at the same time and rejected for now: the Engine is Node, so its size and memory gains shrink, while the desktop host and E2E would have to be rewritten.

## Decision

- Rewrite the renderer from an empty package, `apps/ui`: views, state, styles and tests. Keep only the preload bridge `window.wivyn` and `@wivyn/contracts`. The Engine and the desktop host stay.
- Design is not invented from scratch. Components come from mature libraries and designers' open-source registries, and are adapted to the Wivyn brand.
- One library per job, listed in `apps/ui/stack.json`: shadcn/ui Nova (Radix) for base components; AI Elements, prompt-kit and Cult UI as agent-component sources; Tailwind CSS v4; Lucide; Motion; react-resizable-panels; dnd-kit; Zustand; Sonner. `scripts/ui-stack.test.mjs` rejects an unlisted package, a loose version range, or two versions of one package in the production graph.
- A component is imported only when a screen needs it, then owned: its source is edited to the brand, never overridden from outside, and its origin is recorded in the [package README](../../apps/ui/README.md#component-sources).
- Code is lean and readable, with comments that explain why. Tests cover only IPC boundaries, retry identity, safety rules and core journeys.
- Work proceeds as foundation, then a product component tree (WIVYN-2) that orders the remaining work, then cutover (WIVYN-12). Until cutover, `WIVYN_UI=next` loads `apps/ui` in an unpackaged development build; the default stays `apps/renderer`.

## Consequences

The old renderer keeps working on main while the new one grows, and each step merges on its own. For a while there are two renderers and two design previews. Their shared dependencies must resolve to one version each. At cutover the old package, its tests and its preview are deleted, and the desktop smoke suite is rewritten against the new UI.
