# PR #72 review corrections

Review base: `eb05642a80dcac92ed253239f679e83eba7a05b6` on
`integration/p1-006d`. Same PR; no dependency/runtime/DTO changes or new service.
Production/mounted source: `300de23`; the final transaction-barrier-only native
regression commit is `befc6b3`. No production change followed this mounted snapshot.
Host: macOS arm64, Node 22.22.3, pnpm 10.6.0. Native Pi packages remain 1.2.0.
All data/requests are synthetic; only loopback providers and isolated SQLite.

| Finding | Correction and regression |
| --- | --- |
| P1: all old tasks blocked at startup | Real Engine keyless Web-ceiling reservation, revoke and configured reopen with only that old task; attention closure; fresh safe manual and confirmed routine completion; independent proposal/result Inbox delivery and reopen dedupe; no old tool/model execution |
| P1: seal during budget wait | Real native task model/tool reservation transaction is held inside its Harness callback before commit/return, seal then release; repeated with resume before release. No HTTP send or tool implementation starts; persisted counter remains one. Native model generation need not become terminal immediately after a gate refusal; test observes the actual gate rejection rather than claiming terminality |
| P2: definite refusal vs unknown ACK | Engine v7 stale-capability admission returns policy_denied with authoritative task absence. Mounted Electron cancels review, edits preserved draft, re-reviews current authority and completes. Separate Main fault drops a genuine committed admission reply; remount retains attempt, Cancel remains disabled, same-ID confirmation yields one task/model call |
| P2: attention binding | Mounted A-selected/B-task Inbox navigation opens exact archived B detail outside the first page, then synthetic OS notification click reauthorizes saved itemId, recreates Renderer on same Engine and opens that detail; task remains archived/attention/unclosed and no new provider call occurs |

## Commands and outcomes

| Check | Command | Result |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile` | Pass; install.log |
| Typecheck | `pnpm typecheck` | Pass; typecheck.log |
| Default tests | `pnpm test` | Pass: 451 core/integration + 20 script tests; test.log |
| Focused native | `pnpm exec tsx --conditions=development --test apps/engine/src/proactive-integration.test.ts` | Pass: 20/20; connected.log |
| Smoke | `pnpm smoke` | Pass; smoke.log |
| Build | `pnpm build` | Pass; build.log |
| Production bundle boundary | `pnpm bundle-check` | Pass; bundle.log; excludes new test flags/notification observer |
| Docs | `node scripts/check-docs.mjs` | Pass; docs.log |
| Actual Electron | `pnpm e2e:isolated` | **53/53 passed**, exit 0, no skipped/flaky tests, 10.9 minutes; electron-complete.log / electron-report.json |
| Diff | `git diff --check` | Pass; diff.log |

Initial native test attempts incorrectly passed full admission objects to strict
binding-only reads; correcting fixture inputs fixed invalid_input failures. Initial
model-race tests also assumed gate refusal immediately terminalizes the native
submission; [model-terminal-assumption.log](model-terminal-assumption.log) retains
that failed test attempt. The final check observes the actual production gate's
rejection and physical send/implementation counters, plus persistent usage.
A TypeScript check identified one missing mock parameter annotation; corrected.

The same five new blocked-startup and seal-during-budget regression cases were
copied into a detached worktree at the review base `eb05642`, with that base's
unchanged production code. Its fixture passes through the old string-valued
provider gate result (instead of wrapping the new synchronous-check result);
assertions and the real transaction barrier are unchanged. All five failed (0/5) and the temporary worktree was
removed. [baseline-regressions.log](baseline-regressions.log) records this negative
control; the corrected production version passes all five. Two additional native
cases seal after the asynchronous provider gate has returned, immediately before
its synchronous final check; both sealed and seal/resume reject physical fetch.

An intermediate full run was stopped explicitly with SIGTERM (exit 143) after
source review found that a notification already auto-opens the proactive panel:
the test must assert the target detail rather than click its now-disabled entry
button. This was a test expectation correction, not a native GUI fallback. The
final full runner uses the source hashes in [source-manifest.json](source-manifest.json).
The unknown-ACK test also checks that the separate history retry button cannot
replace a still-retained admission identity.

## Electron iterations

`electron-focused-failed.log` retains the auxiliary 1/3 pass attempt: its errors
were an exact label locator after controlled-textarea updates and assuming that
the 18th Inbox item was on its 16-item first page. Role/name textbox lookup and
actual Next page navigation correct those test expectations without weakening the
production assertions. `electron-focused-passed.log` records 3/3 after correction,
including the history-retry identity guard. The source appends a public source
conversation/task binding and clears old task detail before a new target read.

These auxiliary commands ran **inside** the Linux container launched by
`pnpm e2e:isolated`, under a separate `xvfb-run -a`, using the already built real
Electron/Engine. A separate copied spec and `/tmp` output directory avoided changing
the ongoing full suite's source/report paths. Command: `pnpm exec playwright test
-c tests/desktop/playwright.config.ts tests/desktop/proactive-review-check.spec.ts
--grep 'Mounted manual|Mounted real committed|Cross-conversation'
--output /tmp/wivyn-72-focused-v2 --reporter=line` (inside the container).
They supplement, and do not replace, the final complete isolated suite.
The first full runner completed 51/53; its only failures are those same label
and first-page assumptions (`electron-first-full.log`, artifacts `run-V5A0YB`).
Both subsequent superseded snapshots were stopped with SIGTERM (exit 143):
`electron-superseded-1.log` (`run-BIlcyW`) and `electron-superseded-2.log`
(`run-o2m5qY`, also holding the exported auxiliary artifacts). Their cleanup and
exit records are retained. No native macOS GUI was launched.

## Limits

Electron must run in Docker/Linux/Xvfb on this macOS host. Synthetic tray and OS
notification handles exercise the actual adapter, private route and window/Engine
lifecycle; they do not certify native macOS notification permission/delivery,
suspend/shutdown, IME, screen readers or Windows. No effects already dispatched
before seal are rolled back, and committed reservations are not refunded. Native
refusal does not imply immediate task terminality. No automatic MCP reconnect,
unsafe replay, identity deletion, owner-lock cleanup or secure-erasure claim.


## Final complete isolated artifacts

Final run: `e2e-artifacts/run-D1itVv` on Linux/aarch64 under Docker/Xvfb,
production/mounted source `300de23`. Actual Electron/Engine tests: **53 passed**,
0 unexpected, 0 skipped, 0 flaky, exit 0. The separate native regression-only
commit `befc6b3` tightens the SQLite barrier without changing production or mounted
source. Container and per-run image were removed by the runner; cleanup is also
checked in cleanup.log. Complete local HTML and all native traces remain in the
ignored run directory. No native macOS GUI or live external service was used.

- [Complete runner log](electron-complete.log), [full Electron JSON report](electron-report.json), [environment](electron-environment.json), [exit result](electron-result.json).
- [Definite refusal → fresh review screenshot](assets/manual-refusal-fresh-review.png).
- [Unknown ACK → same task identity screenshot](assets/manual-unknown-ack-same-identity.png).
- [Archived cross-conversation attention after notification/window recreation](assets/attention-archived-cross-conversation-notification.png).
- [Actual native trace of the cross-conversation journey](assets/attention-native-trace.zip).
- [Artifact sizes, source paths and SHA-256](artifact-index.json); [production/mounted/native test file hashes](source-manifest.json).


### Viewport follow-up

The complete `c58912c` snapshot passed 53/53 in `run-h3QR0I`; its log/report
are retained as electron-pre-layout-complete.log / electron-pre-layout-report.json.
Screenshot inspection showed the correctly loaded detail was below the 16 task
summaries ([before](assets/attention-before-layout.png)). `300de23` moves the
existing detail ahead of the history list and asserts the target text is in the
actual viewport both before and after notification-driven Renderer recreation.
The focused viewport suite passes 3/3 (`electron-viewport.log`), and all 11
source hashes in the running full-suite container match the committed manifest
(`container-source-hashes.log`). The full final isolated suite also passes **53/53** against `300de23`, including
both viewport assertions; `electron-complete.log` and the final report above
record this final source separately from the earlier green snapshot.
