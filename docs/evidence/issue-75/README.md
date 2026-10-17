# Issue #75: selected saved conversation Find

Implementation and regression scenarios are present; **actual Desktop acceptance
and mandatory repository gates await the controller**. This evidence page does
not claim a mounted Electron pass. The task snapshot has Node 22.22.3 but no pnpm,
node_modules, Docker CLI, network or dependency access.

The implementation retains Engine SQLite → Pi Durable → validated private snapshot
→ React as the sole history path. `Transcript` filters snapshots by selected UUID;
`transcript-find.ts` searches saved user text and only `answered` answers. Query,
ordered occurrence identities and reading state stay in renderer memory. Find
imports no bridge/client or storage code. Its updates leave the existing Activity
attachment keyed by conversation, with unchanged effect dependencies. Consequently
Find adds no IPC or model operation; ordinary polling continues independently.

The [matcher regressions](../../../apps/renderer/src/transcript-find.test.mjs) use
synthetic projection-shaped data solely for pure matching checks. The six
[Desktop scenarios](../../../tests/desktop/find.spec.ts) use the unchanged shared
fixture: real `_electron.launch`, actual utilityProcess, Pi Durable/SQLite and
real submissions to the deterministic loopback provider. They do not replace
`window.wivyn`, inject snapshots or substitute browser pages.

| Acceptance | Observable assertions and connected source | Evidence state |
| --- | --- | --- |
| A1 | Saved literal scenario opens the labelled launcher and asserts query focus. Keyboard/media scenario uses Ctrl/Cmd+F and checks hidden transcript cannot open Find from any of the three panels. `main.tsx` supplies explicit conversation visibility. | Desktop execution pending |
| A2 | Three local matcher tests cover literal English case, Chinese, emoji/source offsets, punctuation/brackets/HTML-like strings, whitespace, non-overlap, boundaries, missing/wrong snapshots and 200/201 limits. Saved literal scenario checks per-message text unchanged and exact mounted counts; keyboard scenario checks empty/no-match and native input limit. | Matcher 3/3 passed; Desktop pending |
| A3 | Literal scenario walks all 20 actual occurrences in transcript order, alternates Next/Enter, wraps in both directions, and verifies active ID/count. Every target must fit inside both the window and history scroller. Unchanged saved snapshot and provider count prove no submission. | Desktop execution pending |
| A4 | Keyboard scenario exercises Escape/Close focus, compositionstart/end, isComposing and 229, draft preservation, both 900×700/760×560 windows, forced colors, reduced motion, outline and fully visible controls. | Desktop execution pending; native OS IME/screen-reader certification excluded |
| A5 | Literal scenario verifies inert selectable HTML-like text. A/B scenario excludes draft, provisional Activity and pending status. Retained/failure scenario checks unadmitted input and failure labels. Tool/hidden-task scenario executes a real read ToolTask and completed hidden task, then proves their internals/instructions/results do not match in ordinary history. | Desktop execution pending |
| A6 | A/B scenario asserts query/highlights absent immediately after switching, distinct saved results, fresh search on return and both independent drafts. Retained-admission scenario compares actual journal bytes before/after search and leaves its original draft/identity intact. | Desktop execution pending |
| A7 | Literal scenario samples selected ID and scrollTop across multiple polling intervals. A/B scenario commits a held native answer, updates count from 1 to 2 and preserves old active ID, focus and scrollTop. Keyboard scenario checks clearing/closing keeps scrollTop, Latest returns to bottom, and a later real answer follows normally. | Desktop execution pending |
| A8 | Restart scenario fully stops Electron/Engine using fixture PID/lock cleanup assertions, relaunches keyless, compares saved occurrence IDs and navigates after graceful Engine SIGTERM. Another keyless reopen compares persisted snapshot unchanged. Literal scenario compares authoritative snapshots and provider counts before/after Find. | Desktop execution pending; no extra Find bridge call also follows directly from connected source |
| A9 | STATUS, renderer README and this acceptance map are updated. Existing harness/discovery remains unchanged. Required controller commands and synthetic artifact destinations appear below. | Mandatory gates blocked locally |

Local command output is retained in [local-checks.txt](local-checks.txt). Checks
actually available here are the three matcher tests, syntax checks of the helper
and Desktop spec, and `node scripts/check-docs.mjs`. Syntax checks are not
TypeScript typechecking and matcher tests are not mounted Electron verification.
Every attempted pnpm gate failed to start with `ENOENT` (pnpm absent); none ran.

Controller verification against the exact reviewed source is still required:

```sh
node --test apps/renderer/src/transcript-find.test.mjs
pnpm typecheck
pnpm test
pnpm smoke
pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
pnpm e2e:isolated
```

The existing runner will retain run-specific synthetic artifacts under
`e2e-artifacts/run-<unique>/`: environment/result JSON, build/Electron logs,
`test-results/desktop-report.json`, screenshots, traces and
`playwright-report/desktop/index.html`. The new scenarios request named synthetic
screenshots including `find-literal-selected`, `find-before-answer-commit`,
`find-disconnected-keyless`, `find-forced-colors-900`, `find-forced-colors-760` and
`find-excludes-tools-hidden-tasks`; the unchanged fixture also captures each
window/trace on shutdown. **These artifacts have not been generated locally.**
The controller must link its actual run and results before A9 can pass. No native
macOS or browser-only run can substitute for this gate.

Selected-conversation full snapshots remain unpaginated. There is no index,
cross-conversation search, search persistence or new provider/storage capability,
and no large-history speed, native platform accessibility or release claim.
