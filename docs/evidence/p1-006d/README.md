# P1-006D production integration evidence (#67)

Review branch `integration/p1-006d` starts at fetched `origin/main` **012434c30576d91e12ec4d1ac80940f61f4a09fe**. That base includes merged Stage 0 and A/B/C. Worktree: `/Users/yem/Developer/personal/side-projects/Wivyn-p1-006d`. Parent #62 was independently closed by Yeman-sker at 2026-10-16T15:56:06Z (GitHub issue event, no commit_id). This work neither closes nor reopens it; the PR uses Closes #67 and Refs #62. Integration owner acceptance remains pending. No merge, release or deployment is part of this work.

## Delivered production path

Private ordinary chat → immutable A proposal → exact owner preview/confirmation → due A occurrence → B verifyAndBind/native admission in the same SQLite transaction → commit → safe native start → every physical model HTTP attempt/final ToolTask reservation → B committed result/attention + Action facts → durable delivery journal → C Inbox → owner read/hide/destination review or explicit new journaled result-reference request. B alone owns task writes after legacy upgrade. One Engine/Harness/database/owner lock remains.

Source commits: d145532 (production integration), 6745331 (mounted Electron journeys), 8f8a4bc (reviewed ceiling/keyless/v6 recovery fixes), f113b79 (level-one application heading in resident test). The existing Electron shell mounts Routines/Inbox/Tasks/Settings and reuses the A/B/C controlled components. Default-off resident/notifications use the existing controller/adapters. Activate recreates only Renderer. Full Quit seals before draining and closing resources. No auto-connect, wake execution, login launch or extra runtime/database exists.

## Acceptance and evidence map

| Acceptance | Production or mounted check | Evidence / interpretation |
| --- | --- | --- |
| Latest isolated baseline | fetch + independent worktree/branch from 012434c | Base above; original worktree's untracked docs/design untouched |
| Pinned paused startup and legacy migration | Default B lifecycle and connected legacy fixture tests; Engine bootstrap | B initialize/configure/quarantine precedes ordinary replay/resume; migration evidence retained |
| More than 100 retained completions | `proactive-integration.test.ts` physical retry + 101 production tasks | 102 physical sends; early result retained after reopen, 100 non-archived summaries after archive; old v6 list refuses upgrade rather than truncating |
| A+B same transaction and stable recovery | `routine-task-integration.test.ts`, five real composed SQLite scenarios | Normal bind; rollback leaves no task; lost ACK converges; full capacity leaves blocked + taskId=null then same IDs retry; concurrent pause prevents admission |
| Physical provider and final tool budgets | Production injected fetch and guarded execute; retry/revoke integration | Internal HTTP retry increments persistent model count; commit-then-revoke final reservation prevents implementation and leaves zero tool calls |
| Action ambiguity and inspected attention | Production ToolTask commits Action then simulated ACK loss | Real pending proposal persists and enters C Inbox; closure refuses until related Action denied; no file appears; reopen retains closed attention and dedupe |
| Private chat proposal and exact owner confirmation | Connected Engine and `proactive.spec.ts` mounted journey | Native proposal discovered after reopen; wrong revision/digest rejects; confirmation permits actual due native task |
| Calendar, grace, overlap, rollback | A default calendar/reconciliation suite plus real A+B tests | Gap/fold/Lord Howe/forward/backward/coalescing/overlap tests remain authoritative; no OS sleep execution claim |
| Renderer-independent Inbox | Connected C + resident mounted journey | Persisted facts/results/read/hidden survive reopen; actual Engine delivers with all Renderers destroyed; saved-ID lookup independent of visible filter |
| Strict private v7 and destination reauthorization | Shared roundtrip/size tests, Engine route, Main/preload checks, actual Electron security scenario | Owner/top-frame/app URL, UUID correlation/kind, strict DTO/bytes; result/task/routine/proposal/Action targets remain distinct |
| Owner follow-up | Mounted result → draft → owner Send + existing pending journal | No model request on viewing/staging; fresh request/result binding; Engine reference origin excluded from memory/proposals |
| Long-term management | Paged components/default tests + mounted revise/pause/resume/end | Occurrence/proposal/task/Inbox next remains usable on empty filtered pages; original unknown operation IDs and editor drafts retained in-window |
| Sticky privacy, no marker on empty reads | Four production first-proposal/settings snapshot/submit races + default A/B/C corruption tests | HTTP 403 before admission, no requests added; settings disable remains private; HTTP reopen refuses; empty/default/unknown reads remain marker-free |
| Seal and startup ownership | Production seal/Action test + actual SQLite close-ACK failure injection | No new chat/task dispatch after seal; approved Action requires explicit resume after wake; uncertain startup close retains lock and a second owner is denied |
| Resident lifecycle and notifications | Existing OS adapter simulations + mounted real Engine journey | Real Engine/SQLite/window recreation; tray is explicitly simulated in the isolated resident test. Generic notifications/claim crash windows are adapter/native tests, not OS delivery proof |
| Required verification | Command table below | Final command results are updated after completion; no pending check is treated as passing |

## Commands and results

Host toolchain is Node 22.22.3 / pnpm 10.6.0. Pi Durable / Pi AI / Chord stay pinned at 1.2.0; Temporal 0.5.1; Electron 44.7.2 / Playwright 1.64.1. Actual isolated Electron utilityProcess uses Node 24.21.0. All provider/search/MCP data is deterministic synthetic loopback fixture content. Private prompt sections expose public capability UUID/label choices only; a connected chat-proposed Web routine executes one actual Web ToolTask inside its confirmed ceiling. No live provider credentials or private owner data are used.

| Check | Command | Result / log |
| --- | --- | --- |
| Frozen install | `pnpm install --frozen-lockfile` | Pass — [install-final.log](install-final.log) |
| Typecheck | `pnpm typecheck` | Pass — [typecheck-final.log](typecheck-final.log) |
| Default tests | `pnpm test` | 444 core/integration + 20 script tests passed — test-final.log |
| Smoke | `pnpm smoke` | Pass — [smoke-final.log](smoke-final.log) |
| Build | `pnpm build` | Pass — [build-final.log](build-final.log) |
| Bundle boundary | `pnpm bundle-check` | Pass — [bundle-final.log](bundle-final.log) |
| Docs | `node scripts/check-docs.mjs` | Pass — [docs-final.log](docs-final.log) |
| Desktop | `pnpm e2e:isolated` | Pass — **50/50**, exit 0, no skipped/flaky tests; e2e-final-50.log |
| Diff | `git diff --check` | Pass — [diff-final.log](diff-final.log) |

`real-ab.log`, `proactive-connected.log` and `action-connected.log` record focused native runs. Default test output additionally discovers all A/B/C/Resident/Renderer suites. This is correctness evidence; no latency, cost, speed or quality improvement claim is made.

## Baseline and Electron iterations / artifact retention

- `baseline-test.log`: initial default discovery after including merged module suites failed because compiled contracts exports did not exist yet. `baseline-build.log` builds them; `baseline-test-after-build.log` records the passing baseline: 426 core/integration and 20 script tests. No test failure is concealed by treating an unbuilt workspace as a production defect.
- `e2e-first.log`: 42/46 old-snapshot scenarios passed. Four expected tool/bridge allowlist assertions required updates after new production interfaces; the failures are retained.
- `e2e-second.log`: 47/49 passed. Failures exposed test fixture window selection (the untrusted security-test window displaced the owning page) and an asynchronous desired-setting checkbox assertion. Fixed by following replacement windows only after the old page closes, and click + authoritative checked assertion.
- `e2e-third.log`: cancelled with SIGTERM during build after noticing that the window-listener text replacement had not matched; runner exit 143 and cleanup retained. No native fallback.
- `e2e-final.log`: full 49-scenario follow-up passed 49/49 (10.4 minutes), including actual resident Engine/Renderer destruction/recreation.
- `e2e-final-source.log` and `e2e-verified.log`: cancelled with SIGTERM while final reviewed-capability regressions were being incorporated, before spending a full run on superseded snapshots. Exit/cleanup records are retained.
- `e2e-acceptance.log`: 49/50 passed; the legacy v6 retry of a v7-created task exposed a review-digest compatibility conflict. Native regression and final admission logic now return the unchanged original task for an identical v6 retry while still refusing changed v7 reviews. All four new proactive journeys passed. `e2e-complete.log` and `e2e-reviewed.log` were cancelled after identifying that same defect in their superseded snapshots; cleanup retained.
- `e2e-pass.log`: 49/50; v6 compatibility is fixed and passes. Resident readiness used a same-named application h1/transcript h2 locator and failed strict mode after history restored quickly. The test now explicitly selects the application level-one heading.
- `e2e-final-50.log`: final source/test head f113b79, **50/50 passed**, no skipped/flaky tests, exit 0 (10.4 minutes). Docker container/image cleanup completed.
- `test-review-digest-failure.log` retains the regression that showed changed reviewed capabilities were not compared on duplicate manual admission. The final dedicated nullable reviewDigest field and default-test regression now cover duplicate after revoke/reopen and conflict on changed review. The occurrence-only admissionHash invariant is preserved. A separate real-providerless queued task test preserves its existing Web ceiling through keyless admission and executes the Web ToolTask when the configured provider returns.

Each isolated runner exports screenshots, native traces, boot/process metadata, JSON and HTML reports under its unique ignored `e2e-artifacts/run-*` directory. Final-source screenshots and one native trace per proactive journey are committed in assets/; [artifact-index.json](artifact-index.json) records source paths, byte counts and SHA-256 hashes. [electron-report.json](electron-report.json), [electron-environment.json](electron-environment.json) and [electron-result.json](electron-result.json) retain the full test report, environment and runner exit. Only synthetic fixture artifacts are eligible for repository evidence.

## Limits and follow-ups

Native macOS trays, notification permission prompts/delivery, real suspend/resume/shutdown deadlines, OS screen readers/native IME and Windows are not certified by Linux/Xvfb. Resident tests label their simulated tray explicitly; notification crash windows/controller ordering remain simulations over real native C storage where applicable. No work executes while the app is stopped or machine asleep. An already-sent external operation cannot be cancelled retroactively.

No power-loss/fsync/exactly-once filesystem guarantee, stale-lock auto-reclamation, installer/signing/release, automatic MCP reconnect, login startup, retention eviction/secure erasure or real-model quality claim is added. Histories/caches/WAL accumulate and ordinary conversation/admission lists retain existing unpaginated lookup cost. Paging bounds replies/scans without a large-history performance claim. Notifications may be missed by claim-before-send design; they never substitute for Inbox.

## Final mounted artifacts

- [assets/result-reference-new-chat-draft.png](assets/result-reference-new-chat-draft.png) — 41,683 bytes.
- [assets/routine-exact-private-preview.png](assets/routine-exact-private-preview.png) — 76,441 bytes.
- [assets/routine-result-persistent-inbox.png](assets/routine-result-persistent-inbox.png) — 74,393 bytes.
- [assets/proactive-Mounted-chat-pro-ed38a-xplicit-journaled-follow-up-trace.zip](assets/proactive-Mounted-chat-pro-ed38a-xplicit-journaled-follow-up-trace.zip) — 1,096,873 bytes.
- [assets/routine-owner-revision-lifecycle.png](assets/routine-owner-revision-lifecycle.png) — 52,596 bytes.
- [assets/proactive-Mounted-pending--695cb-ft-survive-panel-navigation-trace.zip](assets/proactive-Mounted-pending--695cb-ft-survive-panel-navigation-trace.zip) — 1,213,371 bytes.
- [assets/resident-same-engine-delivery.png](assets/resident-same-engine-delivery.png) — 32,491 bytes.
- [assets/proactive-Resident-close-r-3d087-er-in-this-isolated-journey-trace.zip](assets/proactive-Resident-close-r-3d087-er-in-this-isolated-journey-trace.zip) — 764,184 bytes.
- [assets/proactive-Unconfirmed-sche-35dae-ginal-preview-digest-expiry-trace.zip](assets/proactive-Unconfirmed-sche-35dae-ginal-preview-digest-expiry-trace.zip) — 499,478 bytes.

Full local HTML report and all native traces remain under `e2e-artifacts/run-sS58hn` (ignored generated artifacts). Production source is 8f8a4bc; final test head is f113b79. The original main worktree was not edited.

Committed text logs normalize trailing whitespace only for git diff checks. Raw isolated runner output remains in each ignored run directory; binary screenshot/trace hashes are unchanged.


## PR #72 review follow-up

The original 444/50 acceptance above predates the four review findings.
[Review corrections and independent regression evidence](review-72/README.md)
record the blocked-startup recovery, seal-during-budget race, definite/unknown
manual admission UI, and exact attention navigation corrections on this same PR.
