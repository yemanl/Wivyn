# ADR-0011: Frontend v2, a full renderer rewrite on a fixed stack

> **Superseded** by [ADR-0019](0019-native-core.md) (proposed, 2026-11-09): the React renderer is replaced by a native macOS app. Its visual direction carries over; its stack does not.

Status: owner decision, 2026-10-23. Tracked in Linear (WIVYN-1, WIVYN-3). Extends the [redesign baseline](../design/README.md); keeps Electron ([ADR-0006](0006-electron-desktop-e2e.md)) and lean verification ([ADR-0010](0010-lean-verification.md)).

## Context

Two rounds of rebuilding `apps/pergola` left it still unattractive and hard to change. The libraries were not the problem. The code around them was: registry components were imported in bulk, generated source and hand-written state code grew large, and styles were layered over components from outside. Tauri was considered as a host at the same time and rejected for now: the Engine is Node, so its size and memory gains shrink, while the desktop host and E2E would have to be rewritten.

## Decision

- Delete the previous renderer, its preview and its UI tests outright, and rewrite `apps/pergola` from an empty package: views, state, styles and tests. Nothing is carried over. Keep only the preload bridge `window.wivyn` and `@wivyn/accord`. The Engine and the desktop host stay.
- Design is not invented from scratch. Components come from mature libraries and designers' open-source registries, and are adapted to the Wivyn brand.
- One library per job, listed in `apps/pergola/stack.json`: shadcn/ui Nova (Radix) for base components; AI Elements, prompt-kit and Cult UI as agent-component sources; Tailwind CSS v4; Lucide; Motion; react-resizable-panels; dnd-kit; Zustand; Sonner. `scripts/renderer-stack.test.mjs` rejects an unlisted package, a loose version range, or two versions of one package in the production graph.
- A component is imported only when a screen needs it, then owned: its source is edited to the brand, never overridden from outside, and its origin is recorded in the [package README](../../apps/pergola/README.md#component-sources).
- Code is lean and readable, with comments that explain why. Tests cover only IPC boundaries, retry identity, safety rules and core journeys.
- Work proceeds as foundation, then a product component tree (WIVYN-2) that orders the remaining work. Desktop smoke journeys are rewritten as their screens return; only the UI-independent security boundary case stays meanwhile.

## Consequences

No old code is left to work around, at a price: until the screens are rebuilt, the desktop window shows only a placeholder and the owner cannot use the product through it. Engine data is untouched and reappears as each screen returns. The old renderer stays readable in git history for reference while building the component tree.
