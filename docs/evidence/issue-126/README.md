# T-11 / Issue #126: shared Nova work rows

Status: implementation integrated with merged T-10; current host validation, comparable captures and independent acceptance remain pending.

`WorkRow` composes Nova Item/Media/Content/Title/Description/Actions. Item `asChild` retains direct native `li` children, public hooks, refs, list hierarchy and original control order. The composition owns no navigation, transport, sorting, selection, state, timer or recovery. Existing strings remain inert, wrapped and unclamped. Unread is a pale decorative dot beside the retained Read/Unread text.

Inbox, routine/proposal/occurrence lists, shared task summaries in both entry points and Activity use the row. T-10's proposal Confirmation stays inside a borderless row composition, preserving its source/effect/answer card. T-9's ChainOfThoughtStep and SystemMessage remain the actual Activity presentation. Existing detail/result, receipt and recovery regions receive scoped token styling; the committed-answer reader, Find, hooks and controller lifetimes retain ownership.

## Provenance and dependencies

The earlier PR #127 candidate `26525a9babf696ef2823c60469f650217e2ee281` generated Item through pinned CLI `shadcn@4.22.1` using the configured `radix-nova` registry:

```sh
pnpm dlx shadcn@4.22.1 add item --cwd apps/renderer --dry-run
pnpm dlx shadcn@4.22.1 add item --cwd apps/renderer --view
```

Official source: <https://ui.shadcn.com/r/styles/radix-nova/item.json>.
The inspected CLI source was applied with local `cn` and Separator imports; library behavior was retained. The current integration reuses the Separator already delivered on main. No dependency, package manifest, lockfile or workspace-configuration change is introduced. The historical registry/CLI/graph/verification files are preserved owner-locally in `state/manual-t11-prior-evidence`; they describe the earlier candidate, not current acceptance. Current source hashes and frozen production versions will be bound in the final evidence index.

The handwritten WorkRow is an application composition of Item slots, preserving domain-native semantics rather than implementing a competing widget. Existing controls remain separate; no clickable ancestor or extra tab stop is added. Root styles use canonical opaque surfaces and hairlines, without glow, glass, pills or edge stripes.

## Acceptance and verification

| Criterion | Implementation / proof requirement |
| --- | --- |
| A1 shared row | Inbox, proposal/routine/occurrence, shared task summary and Activity consume WorkRow; default-discovered SSR tests cover every consumer, forwarded refs/hooks and complete inert content. |
| A2 ordering and unread | Existing filters, explicit paging/selection/read decisions and nesting are unchanged; native comparison exercises unread/read and outside-filter detail. |
| A3 results and Activity | Original task/result/Action bindings, report staging/Find/reader and provisional/committed/last-observed projection remain. Native comparison covers both report entry points and real tool Activity. |
| A4 recovery | Run now, exact receipts, custody, repair/expiry/revision and focus owners remain; only presentation classes/rows change. Existing restart and held-reply suites remain mandatory. |
| A5 appearance/accessibility | Identical comparison-spec source captures 13 native states at both desktop sizes, with forced-color/reduced-motion and keyboard checks. A separate candidate-specific native case verifies Item semantics, pale unread state and unclamped metadata. |
| A6 full gates | Current-head frozen preparation, docs/typecheck/tests/smoke/build/bundle, COMPLETE isolated Electron, actual before/after PNG inspection and fresh independent Review are required. |

Working-tree integration typecheck and complete tests pass. Those diagnostics are not exact-head host acceptance. Historical PR #127 offline results and the Docker-space failure do not establish current acceptance.

`tests/desktop/work-rows-comparison.spec.ts` contains the two baseline-compatible native journeys. Only that identical file is overlaid on merged T-10 for baseline capture; a separate `work-rows.spec.ts` holds candidate-only checks. Both sides record actual PNG/spec/source/runtime hashes. The host must bind the baseline product and test-only overlay identities separately and inspect all comparable pairs. No Source, Electron or screenshot pass is claimed until actually collected.

Native macOS IME/screen-reader/tray, Windows and packaging certification remain unverified. T-12, T-13 and T-14 follow after acceptance in the original order.

The first integrated full run exposed a late detail reveal scrolling the focused
parent return control out of view. A detecting modeled commit regression fails
against that source (2 passed / 1 failed). The shared reveal now consumes its
one-time request without moving a focused control outside the instructions;
body/instruction reveal still works, and later commits cannot replay it. The
original mounted routine-run assertion and timeout remain unchanged.
