# Issue #105: committed report → selected ordinary composer

Implementation is **ready_for_validation**, not accepted. The assigned snapshot
contains Issue #105 with no Review findings or prior failing Electron files.
Only this report-follow-up transition is implemented. The controller owns the
final exact-head installation/gates, complete isolated Electron run and fresh
independent Review.

## Reproduction and implementation

The first new default-discovered regression run failed **0/4 passed**: each of
main → CapabilityManager → ExecutionManager → TaskWorkspace dropped the staging
callback, and retained-admission staging returned a silent boolean. The failing
commands used the preinstalled frozen offline dependencies, Node 22.22.3 and
pnpm 10.6.0. No actual Electron reproduction was possible in Coding.

`useConversation` remains the sole ordinary draft/admission/reference owner.
A pure preflight validates the loaded TaskResult and the selected registered,
unarchived, connected destination, refuses retained/in-flight admissions, encodes
the existing labelled JSON excerpt (at most 1,800 UTF-16 units), and checks the
whole message including the original draft against 4,000 units. Only a successful
plan changes the draft and in-window result association together. Refusal preserves
both, including the original immutable pending request. The originating B task
never selects the ordinary destination. Both panels identify the selected ordinary
chat by title/public UUID.

Skills & actions now forwards the shell callback through its existing managers.
Tasks and Inbox display fixed safe refusals directly beside the committed report
with an alert and keep the source control/report mounted. Inbox stages its exact
already loaded, bound report synchronously, avoiding another result read and its
late completion entirely. Explicit follow-up also retires older saved navigation.
Existing result/detail/item generations continue to fence source reads; task
result reads now suspend on disconnect while preserving confirmed content.

The shell closes panels only on a `staged` disposition. Composer focus is consumed
once in the layout commit after inert/hidden ownership is removed, with matching
destination/view/connection checks and preventScroll. There is no delayed frame
callback that can steal focus from a later view. Composition/229 guards apply to
follow-up buttons. Existing shared styles supply wrapping, themes, forced colors,
reduced motion and visible native control focus.

Staging performs no transport call or UUID allocation. Only explicit owner Send
uses the existing Engine result reference validation, fresh ordinary request ID,
Main admission journal and current ordinary permissions. No Engine product code,
transport/storage format, dependency, manifest, governance, security policy or
trusted runner/fixture changes are included. Ordinary drafts/associations keep
their existing in-window lifetime; unmount still ends ephemeral result Find.

## Acceptance map

| Criterion | Connected implementation and authored evidence | Execution status |
| --- | --- | --- |
| A1 — exact loaded report and existing selected-chat draft, B → A, no pre-Send effects, composer focus | Callback propagation, atomic shell preflight and commit-time focus. `result-staging.test.ts` executes the production shell function. Native `result-staging.spec.ts` has selected-chat and saved B/A journeys, exact JSON excerpt/draft assertions, original B draft preservation, provider/IPC counters, unchanged task/Inbox state and selected UUID. | Offline regressions pass. Actual Electron **pending_host/unrun**. |
| A2 — visible length/retained/in-flight/unavailable refusal and preservation, route parity | Fixed shared dispositions; adjacent Tasks/Inbox alerts; disconnected freshness copy/disabled live controls. Default tests preserve original draft, association and retained object identity. Native cases check all three routes, both sending/retained states, unchanged journal bytes, report, Find occurrence/reader and usable launcher focus. | Offline regressions pass. Actual Electron **pending_host/unrun**. |
| A3 — obsolete reads/navigation/destination/lifetime/disconnect cannot stage or replace ownership | Synchronous loaded-report handoff, captured selected destination guard, parent saved-navigation retirement and existing lookup generations. New default asynchronous success/failure cases cover replacement, disconnect and unmount; production Inbox callback tests forbid another read and reject mismatches. Two supplemental mounted held-port cases cover report replacement, ordinary selection, close, remount, disconnect/reconnect, newer view, Find/reader/focus and zero staging/effects. Related saved-result/action navigation suites remain unchanged. | Default regressions pass; embedded mounted JSX compiles. Both mounted Electron cases **pending_host/unrun**. |
| A4 — separate Send, exact request/result binding and same-ID recovery through complete restart, current permissions/provenance | Native B/A journey uses the existing real before-admission seam, reads exact persisted request/message, fully quits, explicitly retries the original payload, then fully reopens keyless and compares authoritative request/answer/report without duplicate turns. New Engine regression uses real Harness/SQLite snapshots to assert saved result binding and `reference` origin before/after reopen, same-ID convergence, changed-message conflict, current A Web tools despite B's empty task ceiling, no routine-proposal tool and no automatic memories. | Connected Engine regression passes locally and in full `pnpm test`. Native Electron recovery **pending_host/unrun**. |
| A5 — keyboard, success/refusal focus, compact/media accessibility and preservation | Enter/Space native activation, composition/229 guard, exact focus after successful source close, refusal control retention, both 760×560 and 900×700, light/dark, forced colors/reduced motion, original chat draft/Find/reader/title-filter/pin state and result Find/reader assertions. Supplemental mounted cases preserve deliberate focus and newer views through late replies. Existing Action/task-custody/attention/capability suites remain in default discovery. | Typecheck, unit/integration and build pass. Actual mounted media/focus and native OS accessibility/IME remain **pending_host/unrun** (Linux tests do not certify native OS behavior). |
| A6 — default discovery plus final exact-head complete gates and independent Review | New tests reside under existing `features/tasks/*.test.ts`, Engine root `*.test.ts` and Desktop `*.spec.ts`. No test script/glob or harness change. Six Electron cases authored (four native, two supplemental). | Available offline checks below. Fresh frozen installation, final SHA/diff-bound complete local verification, COMPLETE isolated Electron and fresh independent Review **pending_host/unrun**. No acceptance claim. |

## Executed checks

Coding environment: isolated Linux, Node 22.22.3, pnpm 10.6.0, existing frozen
`node_modules`, no network/credentials, no Docker or executable Electron session.
No fresh dependency installation was attempted. Command logs are temporary
Coding-container files under `/tmp/issue105-*.log`, not final SHA-bound host
artifacts. The controller must retain its own final evidence.

- `pnpm exec tsx --conditions=development --test apps/renderer/src/features/tasks/result-staging.test.ts`: initial **0/4** reproduction; final **25/25** passed. Production function/effect extraction models React commit boundaries; it is not DOM/Electron evidence.
- `pnpm exec tsx --conditions=development --test apps/renderer/src/features/tasks/*.test.ts apps/renderer/src/features/inbox/*.test.ts`: **125/125** passed before nine additional staging/focus cases were added; all are also in the later complete suite.
- `pnpm exec tsx --conditions=development --test --test-name-pattern='B committed report' apps/engine/src/proactive-integration.test.ts`: **1/1** passed against real Harness/SQLite.
- `pnpm typecheck`: passed, including all Desktop specs.
- `pnpm test`: **709/709 core/integration tests passed**, plus **24 script tests passed / one platform skip**.
- `pnpm build`: passed for every package.
- `pnpm smoke`: passed (health/readiness, validation, CORS, Host, body bounds and loopback binding).
- `pnpm bundle-check`: passed (both frontend bundles and production host checks).
- Mounted `result-staging-races.spec.ts` template compiled with its checked-in esbuild options: passed; no DOM or Electron execution.
- Final documentation and post-edit check results are recorded below after execution.

## Host execution and residual limits

New affected files: `tests/desktop/result-staging.spec.ts` (four genuine native
journeys) and `tests/desktop/result-staging-races.spec.ts` (two supplemental held-port
journeys). Related existing suites are `proactive.spec.ts`, `result-find.spec.ts`,
`action-destinations.spec.ts`, `action-destination-races.spec.ts`,
`action-navigation.spec.ts`, `task-result-navigation.spec.ts`,
`saved-result-notification.spec.ts`, `repeated-saved-result.spec.ts`,
`inbox-unread.spec.ts` and ordinary conversation/journal tests. Focused runs are
only diagnostics; all final cases and gates remain mandatory at the same head.

The native refusal case holds only the completion of the existing Main
before-admission handler, after its real validation/journal save/refusal. The
unchanged handler still owns every boundary; no production fault API is added.
The supplemental cases use controlled public task ports in a test-owned region
of an actual Electron window; they cannot demonstrate native persistence,
provider effects or journal recovery.

Required host artifacts remain **pending_host/unrun**: final frozen installation;
SHA/diff-bound docs/typecheck/tests/smoke/build/bundle-check; the complete
`pnpm e2e:isolated` suite; environment and command logs; synthetic screenshots,
traces and JSON/HTML reports; fresh independent Review. Intended screenshot names
are defined in the two specs; none has been generated here. No Docker/native GUI
fallback, exactly-once provider effect, power-loss durability, cross-quit unsent
draft persistence or native OS screen-reader/IME claim is made.

Final post-edit verification: `pnpm typecheck` passed (including both new Desktop
specs); `pnpm test` again passed **709/709 core/integration** and **24 script tests
with one platform skip**; `pnpm build`, `pnpm smoke` and `pnpm bundle-check` passed.
The supplemental mounted JSX bundle compiled again with its checked-in options.
`pnpm run docs` passed for **102 Markdown files / 694 local links**. The final
spec-local journal wait handles initial file absence and waits for the held real
handler completion to be installed; its full Desktop typecheck also passed.
These are actual offline checks, not actual Electron or final SHA-bound host
validation. All host-only entries in the acceptance table remain pending_host/unrun.
