# T-8 desktop shell (Issue #128)

[Issue #128](https://github.com/Yeman-sker/Wivyn/issues/128) implements the second
ordered redesign card, on top of foundation PR
[#125](https://github.com/Yeman-sker/Wivyn/pull/125). It does not incorporate the
separate T-11 work-row candidate. Engine, IPC, DTOs, native titlebar and `apps/web` are unchanged. The owner
additionally approved the durable Electron session needed for width persistence.

## Acceptance map

| Requirement | Implementation | Verification |
| --- | --- | --- |
| Nova Sidebar, resizable main area and persisted width | `DesktopShell.tsx` composes generated Sidebar/Resizable components; 200–360px sidebar, 440px minimum main area, 54px top bar | `desktop-shell.spec.ts`: pointer/keyboard resize, geometry at 900×700 and 760×560, full-process restart |
| Existing navigation and features | Existing Skills & actions, Memories and Routines & inbox launchers move into the sidebar footer, retaining their names, refs, disabled rules and Back paths | Existing conversation/panel/Find/result/recovery Electron suites; new panel-return journey |
| Preserve conversation operations | Existing create/select/rename/archive/filter/pin handlers, keys and public UUID hooks remain; menu buttons compose native buttons | Existing conversations, filter, pins and pin-focus Electron journeys |
| One UI-state store | Zustand owns the shell panel and sidebar width; only width reaches localStorage; Engine data and report/draft/recovery state keep their original owners | Real-store regression covers bounded values, malformed persistence, hostile extra fields and unavailable storage |
| Native titlebar and disclosure | Native BrowserWindow configuration is unchanged; Info retains conversation identity and local-history/provider copy | Existing workspace and new disclosure assertions |
| Complete real Electron verification | Same isolated Linux/Xvfb runner, fixtures, seccomp and default spec discovery | Full-suite outcome recorded below; no native macOS fallback |

## Component provenance

Generated in `apps/renderer` with Node **22.22.3**, pnpm **10.6.0**:

```sh
pnpm dlx shadcn@4.22.1 add sidebar resizable --yes
pnpm --filter @wivyn/renderer add --save-exact zustand@5.0.16 react-resizable-panels@4.14.8
pnpm install --frozen-lockfile
```

The registry uses the existing `radix-nova` configuration. It generated Sidebar,
Resizable, Separator, Tooltip, Input, Skeleton, Sheet and `use-mobile`, reusing
Button, Radix, CVA, cn and Lucide. The first CLI attempt used the host default
Node 26 and was rejected by engine-strict; generation succeeded under the pinned
Node version. No engine-policy override was used.

The sole Sidebar source adaptation removes its global Cmd/Ctrl+B listener and
cookie writes: this task uses its noncollapsible desktop mode inside the library
split, so neither an invisible collapse state nor an editor shortcut is needed.
Its composition, refs, native buttons and accessibility attributes remain intact.
The generated mobile/sheet branch is unused; 760px retains the desktop sidebar.

`DesktopShell` is application composition of the library primitives. `shell.css`
provides token-based frame geometry and presentation. No replacement resize,
menu, tooltip or dialog implementation was written. No Engine state is placed
in Zustand. Storage failure affects only saving a layout preference.

The Preflight regression distinguishes globally reset file controls from the
generated Input’s class-scoped `file:` utilities. The global-reset assertion stays
active. The existing result-staging spec now locates launcher focus within the named
Workspace panels navigation instead of the former top bar. Its focus-count,
report/draft preservation and no-effect assertions remain.

## Durable desktop preference owner

Independent review and genuine complete-process restart at `6d3c04a` reproduced
296px before Quit and 240px after reopen. The previous `wivyn-desktop` Electron
partition was in memory, so renderer localStorage could not meet persistence.
The owner explicitly authorized all necessary changes and rejected compatibility
debt. Main now uses one `DESKTOP_PARTITION = 'persist:wivyn-desktop'` constant for
both BrowserWindow and protocol registration. No migration of the old ephemeral
session is needed. Browser session storage now lives in Chromium userData; the
renderer writes only the bounded width, never panel, draft or Engine state.
Sandbox/context isolation, app-local asset and network policies remain intact.
The exact full-process restart assertion remains mandatory and unchanged.

## Full-suite corrections

The first full candidate exposed a duplicate DOM ID: the separator's generated
`_r_2_` collided with an independently mounted task form's `_r_2_`, redirecting
its label association. The separator now has an explicit descriptive ID, matching
the split's already explicit panel IDs. Existing repeated-result tests retain
all their original label, immutable binding, reading and no-effect assertions.

The narrower main region also made an explicitly opened attention task's saved
instructions fall below the viewport. TaskWorkspace now reveals that new detail
once inside its own panel after the authoritative read. It uses the existing
focus-source guard, retires on disconnect/navigation, respects hidden sources and
deliberate focus moves, and leaves committed reports to their existing readers.
Polling and restored reports do not repeatedly reveal. The original native
cross-conversation/notification viewport assertion remains unchanged.

## Actual validation

Product/test commit: `cd9be1f33852a17a8ea20fce015247d317099fb4`, based on foundation
`6ee0792902356a494df6264c43e52bc8932b1b3f`.

| Check | Actual result |
| --- | --- |
| Frozen dependency preparation | Passed in Docker; Node 22.22.3 / pnpm 10.6.0 |
| Docs and complete typecheck | Passed |
| Core/integration tests | 1,029 passed |
| Script tests | 31 passed, one existing platform skip in Linux |
| Smoke, build, bundle-check | Passed |
| Focused previously failed files | 17/17 actual Electron passed |
| Complete isolated Electron | 244/244 passed across four shards, no retries or skips |
| Renderer production graph | 92 external package names, zero duplicate versions |
| Fresh independent source review | No issues found; previous persistence P1 resolved |

The full suite includes genuine pointer/keyboard resizing, full-process/keyless
restart persistence, all existing conversation/filter/pin/Find/result/recovery
paths, both desktop sizes, forced colors and reduced motion. The focused run
retained the original five failing assertions and passed their complete files.
The final source review found no verified focus, Back/remount, polling or stale-read
regression. Its source verdict remained separate from the subsequently completed
full Electron gate.

Actual source-bound machine evidence is owner-local at
`/Users/yem/.local/share/wivyn-loop/state/manual-t8-evidence.json`.
It retains the exact source hashes, full result, per-shard paths, focused artifacts,
review path and the three PNG paths/hashes below. Full Electron artifacts:

- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t8-cd9be1f33852a17a8ea20fce015247d317099fb4/e2e-artifacts/run-pqF49J`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t8-cd9be1f33852a17a8ea20fce015247d317099fb4/e2e-artifacts/run-qvIkjo`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t8-cd9be1f33852a17a8ea20fce015247d317099fb4/e2e-artifacts/run-jKLkyJ`
- `/Users/yem/.local/share/wivyn-loop/snapshots/manual-t8-cd9be1f33852a17a8ea20fce015247d317099fb4/e2e-artifacts/run-x3Wd8J`

| Real Electron screenshot | SHA-256 |
| --- | --- |
| shell-760x560.png | `a317f835c7e56d7f454713aa6fa4b9a334e94c37df384b49f5238e297a76cf47` |
| shell-900x700.png | `3ff9b45384b6ddf9cb4a56a5a0badcba623ffa5a0a21a4080962aa0e3bfa2fee` |
| shell-forced-colors-keyboard-resize.png | `7c11a1bfa71ba573ea86ad8b6ace4f93c119d295dd7140e77afae4c7b73e279c` |

Screenshots contain synthetic fixture data and show the actual Electron client
area; the native titlebar is outside the capture. The 900×700 and 760×560 captures
follow a real resize action, rather than illustrating a fictitious default width.
The corresponding PNG paths are in the machine evidence. Inspection confirms the
inset lacquer sidebar, neutral hairlines, opaque surfaces, visible footer actions,
wrapped text, 54px main header and retained composer/disclosure.

Documentation-only delivery commits inherit this exact complete Electron result
under the existing policy and rerun all ordinary frozen/offline gates. The final
SHA/diff binding is recorded separately in `state/manual-t8-delivery.json`.
Native macOS IME, OS screen readers/tray, Windows and packaging remain unverified;
no performance improvement or release certification is claimed.
