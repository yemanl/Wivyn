# T-11 / Issue #126: shared Nova work rows

Status: implementation and full host validation complete on the review branch. Independent acceptance and merge disposition are recorded in PR #127.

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

## Completed current-head host evidence

Product/test head `2884f71c8a7d7feff950beaba0755aab5dc9929c` is based on merged T-10 `ee633b019704777105b1057889dd0d0267a8a21b`.
The final frozen preparation, docs, full typecheck, **1,035 core/integration tests**,
**31 script passes / one existing Linux platform skip**, smoke, build and bundle
checks pass. Prior-failing routine-run and row files passed **6/6** focused journeys at the
unchanged product source; those cases also pass in this corrected-head full suite. COMPLETE actual isolated Electron passes
**248/248**, with zero failures, retries or skips. The unchanged frozen renderer
graph contains **105 external package names, no duplicate versions**.

Baseline product is merged T-10; its separately bound test-only overlay is
`a0913719c4446f753e949c741b37cc817fd65520`. Only the identical comparison spec is added. Actual baseline
captures pass 2/2. The shared spec SHA-256 is `4c6fc2d6c0e1bd5aeb0c83c7c313f038d0fed93f6dd26d069c3d19a17e991b7b`.
Thirteen states at 900×700 and 760×560 yield **26 pairs / 52 raw PNGs**, plus one
candidate compact-focus image. The host verifies actual hashes and same-size
geometry and creates unscaled labelled contact sheets without altering raw PNGs.

The owner-local `state/manual-t11-evidence.json` retains all source/spec/registry,
PNG and diff hashes, actual report/log paths and complete/focused results. Its
`comparisonPairs` and `state/manual-t11-comparison-final` retain the matched images.
The native titlebar is outside screenshots. IDs/times and async frame timing may
differ; comparison demonstrates actual presentation, not pixel identity or speed.
Rows preserve full wrapped facts and controls; explicit read changes only the
selected update. The report capture targets its complete bounded answer viewport;
receipt details and actual occurrence use their own frames. Forced colors retain
visible focus, text and unread state. Native tool rows remain separate from the
committed answer.

The first new capture found pointer-versus-keyboard modality setup on both sides;
Tab/Shift+Tab fixes setup while preserving the 2px assertion. Later capture review
corrected partial report/occurrence framing with explicit viewport assertions and
render-frame synchronization. The original full-run return-focus regression is
fixed in the shared reveal owner, without weakening mounted assertions/timeouts.
Historical failed heads are retained separately and are not acceptance proof.

Documentation-only delivery reruns frozen/offline gates and inherits this exact
complete Electron proof under existing policy. Final SHA/diff binding is retained
in `state/manual-t11-delivery.json`; fresh independent Review remains a merge gate.
Native macOS IME/screen-reader/tray, Windows and packaging remain unverified.

Independent review of the earlier delivery accepted A1–A6 and found only two
new feature-README clauses with stale pending validation status. Those clauses
now defer to this canonical record. The correction changes Markdown only, but
because the feature READMEs live outside docs/, the corrected head above repeats
all frozen/offline gates and the COMPLETE 248-case Electron suite. No product or
test code changed. Final documentation-only delivery inherits this new full proof;
review disposition remains recorded in PR #127.
