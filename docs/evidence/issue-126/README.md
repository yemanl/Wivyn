# Issue #126: shared Nova work rows

Implementation and authored regressions are **ready_for_validation**. Actual
Electron, comparable baseline/candidate screenshots, fresh frozen preparation,
final exact-head/diff-bound full host validation and fresh independent Review
remain **pending_host/unrun**. This is implementation evidence, not acceptance.
The assigned Issue has no supplied prior failure or Review finding.

## Scope and composition

`components/WorkRow.tsx` composes generated Nova Item, Media, Content, Title,
Description and Actions, using the delivered class utility. Item `asChild` keeps
one native `li`, public keys/hooks and forwarded attributes/ref. It adds no role,
tab stop, clickable ancestor, state, effect, timer, transport or action authority.
Title/description clamping is explicitly removed; full inert text wraps. Decorative
Lucide icons and a pale unread dot add no accessible name or implied execution fact.

Inbox rows, routine/proposal/nested occurrence rows, the shared task history used
by both entry points, and current Activity tool/request rows use this composition.
Task details/results and existing receipt/recovery surfaces receive compatible
scoped classes. Existing controls retain their element types, names, handlers and
native/aria-disabled guards. Styling uses canonical tokens, opaque card surfaces,
hairlines and compact controls. It adds no animation or new scroll container.
The result viewer, independent viewport, Find, reading and all state/recovery
controllers remain unchanged. Production Activity still uses `showCommitted={false}`.

## CLI and unchanged dependencies

Official registry source, the exact dry-run proposal and import adaptations are
retained in [provenance.json](provenance.json), [cli-preview.txt](cli-preview.txt),
[registry-item.json](registry-item.json) and [registry-separator.json](registry-separator.json).
Commands executed from the repository root:

```sh
pnpm dlx shadcn@4.22.1 add item --cwd apps/renderer --dry-run
pnpm dlx shadcn@4.22.1 add item --cwd apps/renderer --view
```

The inspected preview generates only Item and Separator, proposing `cn`, already
installed at 0.5.0. Only the generated source was applied; no installing add command
writes a manifest. CLI `rsc:false` removes Separator's client directive and resolves
its import alias. Ordinary import adaptation points `cn` at the existing local
re-export and Separator at its relative module for source tests. Apart from those
adaptations/final-newline normalization, generated source matches retained upstream
content exactly. App CSS overrides presentation separately from library behavior.
Installed Radix 1.8.1 and CVA 0.7.1 provide all other required primitives.

The root `pnpm list --prod` is empty because root has only development dependencies.
Renderer-scoped `pnpm --filter @wivyn/renderer list --prod --depth 0` output is
[production-list.txt](production-list.txt); the unique package/version projection
of its full production tree is [renderer-production.json](renderer-production.json)
(90 external names plus the local contracts link, zero duplicate versions).
No package, version, manifest, lockfile, workspace, Engine/Main/preload, web,
security/governance or trusted fixture/runner/configuration change is included.

## Acceptance and regressions

| Criterion | Implementation and executed coverage | Remaining host proof |
| --- | --- | --- |
| A1 shared CLI Nova composition/no dependencies | Four new default-discovered `work-rows.test.ts` tests render every consumer, test Slot/native-li/ref/hooks and full inert slots. Retained generated-source checksums and production listings. | Final source/diff and frozen preparation audit. |
| A2 list/order/filter/explicit decisions | Existing Inbox/RoutineCenter/TaskHistory callbacks, paging and controller suites pass. New rows retain direct native children and nested occurrence lists. Read/Unread text remains beside decorative dot. | Native Inbox/filter and complete preservation suite. |
| A3 bindings/results/Find/Activity | All affected result/Action/Back/presentation and Activity reducer/rendering suites pass. No result or Activity ownership changes; final-answer suppression retained. | Both native report entry points, disconnect/reattachment and complete suite. |
| A4 recovery and immutable operations | Existing routine repair/expiry/revision/receipt/custody and connected native tests pass in the full offline suite. Only receipt/recovery classes change. | Existing restart/held-reply files and complete suite. |
| A5 dark desktop/accessibility/screenshots | Full escaped/unclamped text, no extra roles/tab stops and exact hooks covered offline. Three authored native Electron journeys cover both sizes, explicit read/filter, routine receipt/task/Back, both reports/Find and real tool Activity. | Actual Electron keyboard/geometry/forced-colors/reduced-motion and 24 comparable screenshot pairs. |
| A6 exact-head mandatory gates/Review | Actual Coding process outcomes, command hashes and input identities in [offline-validation.json](offline-validation.json). | Fresh frozen preparation, final SHA/diff binding, COMPLETE isolated Electron and fresh independent Review. |

The three initial shared-row tests failed against original markup (0/3), detecting
missing shared list composition/unread presentation. After implementation the four
new tests and all 435 affected renderer tests pass. Existing callback assertions
remain intact. The first full run passed 1,032/1,033 core/integration checks; one
existing static test required the committed-result section's aria-label to remain
the first attribute. Keeping that ordering corrected the presentation without
changing the assertion; the subsequent full run passed all 1,033 checks, followed
by 30 script passes/one platform skip. Final checks are recorded separately below
and in the command record. Builds retain existing upstream `use client` and chunk
size warnings; no speed/bundle-size improvement is claimed.

## Electron captures and host handoff

[work-rows.spec.ts](../../../tests/desktop/work-rows.spec.ts) uses the unchanged
native fixture, real Engine/Harness/SQLite, synthetic model and workspace tools.
Its two `work rows comparison:` journeys use only pre-#126 public contracts so
identical spec source can capture baseline/candidate. Twelve states at both
900×700 and 760×560 yield **24 pairs / 48 PNGs**: routine receipt/occurrence,
Tasks history/report, Skills history/report, Inbox unread/read/selected report and
forced-colors/reduced-motion, plus real tool Activity with both media modes.
The third candidate-only journey checks Item li composition, opaque token colors,
pale unread state, unclamped metadata and compact keyboard focus in actual Electron.

[comparison-plan.json](comparison-plan.json) has **no fabricated source identities,
paths, screenshots or observations**. At execution each comparison test attaches
`work-rows-capture-index.json` with actual PNG paths/hashes, source/spec hashes,
viewport/media and Electron/runtime identity. Host must bind these to baseline and
candidate checkout SHA/diff (including any test-only baseline overlay), inspect
all pairs and record observations/report paths. Source files absent at baseline
are explicitly recorded absent. The plan remains pending until host execution.

Related mandatory Electron files include `inbox-unread.spec.ts`,
`routine-active.spec.ts`, `result-find.spec.ts`, `result-staging.spec.ts`,
`execution.spec.ts`, `capabilities.spec.ts`, `routine-runs.spec.ts`,
`run-receipt.spec.ts`, `routine-revision.spec.ts`, `run-now-custody.spec.ts` and
connected race/recovery suites. Existing assertions, locators, timeouts, retries
and discovery are unchanged. No Electron/Docker command was attempted in Coding;
none is available here. Focused evidence never replaces the COMPLETE same-head
suite and fresh independent Review. Linux evidence will not certify native macOS
IME/screen readers, Windows, packaging, power loss or exactly-once external effects.

Final Coding checks returned direct process status 0, null signal and no spawn
error for complete typecheck, **1,033 core/integration tests**, **30 script passes /
one platform skip**, build, smoke, bundle-check and docs (**112 Markdown files /
901 local links**). The command record binds current source/test/evidence inputs,
with final documentation-only checks recorded separately. No actual Electron or
source-SHA-bound host acceptance is inferred from these offline results.
