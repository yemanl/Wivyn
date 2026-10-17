# Issue #79: saved-conversation title filtering

This record describes the implementation and available local evidence for
[Issue #79](https://github.com/Yeman-sker/Wivyn/issues/79). It does **not** claim a
passing isolated Electron run. The task snapshot has Node 22.22.3, but no pnpm,
node_modules, TypeScript compiler, Electron or Docker. Network/dependency access
is unavailable. No browser substitute, native GUI run or harness change was used.
The controller owns exact-source full-suite evidence and GitHub operations.

## Connected implementation

[App](../../../apps/renderer/src/main.tsx) derives visible rows from the existing
validated list using [the pure title matcher](../../../apps/renderer/src/conversation-filter.ts).
The full list still resolves current metadata. Rows retain public UUID keys and
selection arguments; no filter is passed into `useConversation` reconciliation,
admission or creation. Query edits only update App state; the matcher has no
bridge, logging or storage operations. Existing polling remains unchanged.
Count/empty state distinguish missing metadata from a completed zero-result
filter. React renders titles as text. Sidebar styles reuse existing theme and
focus tokens; forced colors use Highlight.

The query searches stored titles only, with English-only case folding, trimmed
edges and a native 100 UTF-16 unit limit. It is renderer memory only, retained on
selection/panel navigation, reset on New conversation and Renderer recreation.
The selected chat can stay open outside the result set. Transcript Find retains
its independent lifetime and keyboard behavior.

## Acceptance map

All five scenarios below are in the automatically discovered
[conversation-filter Electron spec](../../../tests/desktop/conversation-filter.spec.ts).
They reuse the unchanged fixture's actual `_electron.launch`, built application,
Engine utilityProcess, Pi Durable Harness, Engine SQLite and deterministic
loopback provider. Conversations/titles/history are created through UI operations;
the refresh assertion uses a real concurrent metadata update through the validated
bridge. Tests never inject metadata/snapshots or replace `window.wivyn`.

| Criterion | Observable assertions supplied | Available result |
| --- | --- | --- |
| A1 | Literal/order journey checks labelled field/clear button, polite count and original row order with six saved chats. | Electron execution unavailable. |
| A2 | Literal/order journey covers English case, trimmed whitespace, Chinese, emoji, punctuation, duplicate and inert HTML-like titles, archived participation and archive-label exclusion; snapshots/titles compare unchanged. Keyboard journey types 50 emoji then an extra character to verify the native 100-unit bound. Pure matcher tests cover exact non-English case and surrogate pairs. | 2 matcher tests passed; Electron execution unavailable. |
| A3 | Literal/order journey keyboard-selects each duplicate independently by exact UUID and its distinguishable committed answer; clicks archived and HTML-like rows. State journey hides A/zeroes rows while UUID/history stay intact; Clear restores rows. | Electron execution unavailable. |
| A4 | State journey checks A draft, active Find identity/query and nonzero scroll before/after filtering/clearing; B draft and A reading position survive explicit switching. Lock journey checks disabled filtered rows/New and an ineffective dispatched click during a real uncertain memory write. Retained journey compares original journal bytes and request UUID through filtering/restart/retry. | Electron execution unavailable. |
| A5 | State journey renames the selected A out of results, archives/restores it, observes a real B metadata change through normal polling, preserves query through all panels and clears query on New. Disconnected journey checks truthful failed creation with old UUID/history/draft retained. | Electron execution unavailable. |
| A6 | Keyboard journey covers Tab/Enter/Space activation, visible field/clear focus, 760×560 and 900×700, real light/dark nativeTheme, forced colors/reduced motion, Escape keeping focus and Find, Enter doing nothing, composition/isComposing/229 guards, Ctrl/Cmd+F and viewport geometry. | Electron execution unavailable; synthetic composition is not native IME certification. |
| A7 | Retained journey performs full shutdown/keyless reopen, checks empty filter, durable titles/archive flags/selected UUID, retained payload and one same-ID committed turn; another keyless reopen verifies saved history and repeated title lookup. Disconnected journey filters cached metadata while preserving warning/history/draft. Model-call counts and saved-state comparisons check absence of model/mutation effects. App/matcher inspection confirms no bridge operation was added for filtering. | Electron execution unavailable; no live bridge-traffic measurement claimed. |
| A8 | STATUS/renderer README document title-only scope and ephemeral query lifetime. Commands below record actual local results. Existing fixture will retain screenshots/traces/runtime/process metrics; the trusted isolated runner exports run-specific environment/logs and JSON/HTML reports. | Full-suite/gate evidence remains blocked by missing tools/dependencies; no artifacts or passes fabricated. |

## Supplied controller validation and UUID typing

The [supplied controller output](controller-validation-f0b1118.txt) for
`f0b1118702dbe638ac7fd2c0914069fe642c814e` records successful frozen dependency
installation and documentation validation. Package typechecks completed, but the
Desktop-spec typecheck failed with TS2322 at `conversation-filter.spec.ts:168`:
the concurrent rename passed a plain DOM string where `ConversationUpdate`
requires a branded `ConversationId`. The command exited 2 before later gates;
this output does not demonstrate Electron execution or a full typecheck pass.

The refresh regression now resolves that exact DOM UUID from the real validated
conversation list inside the Electron page and uses the returned metadata's
branded UUID for the rename. Missing metadata throws; the returned UUID/title
are asserted before checking the unchanged query, selected UUID and refreshed
rows/count. No cast, contract relaxation, mock or harness change is used.

## Actual local commands

- `node --version`: `v22.22.3`.
- `command -v pnpm`, `command -v tsc`, `command -v docker`: no executable found.
- `node --test apps/renderer/src/conversation-filter.test.mjs`: **2 passed**, exit 0.
- `node --test apps/renderer/src/conversation-filter.test.mjs apps/renderer/src/transcript-find.test.mjs`: **5 passed**, exit 0.
- `node --experimental-strip-types --check tests/desktop/conversation-filter.spec.ts`: exit 0 (syntax only, not TypeScript typechecking).
- `node scripts/check-docs.mjs`: see [initial local output](local-checks.txt) and [rework output](rework-local-checks.txt) for the results against each document state.

The required frozen installation, `pnpm typecheck`, `pnpm test`, `pnpm smoke`,
`pnpm build`, `pnpm bundle-check` and complete `pnpm e2e:isolated` were not run
in this task container;
the required tools/dependencies are absent and cannot be acquired here. Controller
validation must use the unchanged isolated harness against this exact source and
retain the actual run's environment/results, logs, screenshots, traces, and JSON/
HTML reports before accepting A1–A8. Screenshots requested by the new journeys
include literal order, new-flow clearing, retained keyless history, and each
size/theme/forced-color combination. They are future outputs, not existing artifacts.

Live Issue/PR history cannot be rechecked without network. The assigned Issue's
supplied duplicate review and current connected source were the available scope
basis; no GitHub write or commit was performed.
