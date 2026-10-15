# P1-004D integration evidence — Skills, Actions and Activity

Issue [#47](https://github.com/Yeman-sker/Wivyn/issues/47), frozen parent
[#43](https://github.com/Yeman-sker/Wivyn/issues/43). Integration base is the
latest merged `main` containing Skills PR #48 (`407fa3e`), Activity PR #49
(`0c9a267`) and Actions PR #50 (`43ff8ec`). No prerequisite commit was
cherry-picked; this branch descends from `43ff8ec` directly.

This page separates **observed results** from **unverified or deferred**
behavior. Nothing here is claimed as production security, packaging or
accessibility certification, and the parent Issue remains open for owner review.

## What was integrated

| Area | Observed production path |
| --- | --- |
| Engine lifecycle | One Harness/SQLite/ownership lock. Skills, Actions, workspace and memory extensions install before `Harness.open`; deferred ports bind after open and before configuration/resume. |
| Actions | `createActionStore`/`createActionFilesystem`/`createActionService`/`createActionExtension` on the existing Harness and the database-bound canonical workspace. Only `propose_text_action` is model-visible. |
| Conversation identity | Proposal tool resolves `ToolExecutionApi.conversationId` through the native Session registry plus the admission ledger on every invocation; the shared registry never captures root's public UUID. |
| Approval | Private v5 `action_decide` records consent only. Trusted Engine calls `execute` after persisted approval and distinguishes approval, executing and applied. A durable approval whose execution never started is resolved only by an explicit owner `action_resume`. |
| Recovery | `pendingRecovery()` + `reconcile()` run at startup after canonical-grant verification, before configuration/resume. Executing intents are never replayed; ambiguous outcomes are terminal `uncertain`. |
| Skills | `createSkillsLoader`/`createSkillsExtension`/`createSkillSettingsPort` with an explicit `WIVYN_SKILLS_DIRECTORY`, disjointness check against the workspace grant and the sticky `wivyn.skills.history` Session marker. |
| Activity | `attachActivity`/`projectActivity`/`ActivityBuffer` over native `watch()`/`viewState()`, transported as bounded private v5 mailbox polls with attach-before-poll identity pinning. |
| Renderer | `ActivityView` mounted inside the existing transcript; `ActionReview` plus Skills enablement in the **Skills & actions** panel; final answers still come only from the conversation snapshot. |

## Exact commands and observed results

Environment: Apple Silicon macOS host; unattended desktop execution only through
`pnpm e2e:isolated` (OrbStack Docker `linux/aarch64` + Xvfb). Node 22.22.3,
pnpm 10.6.0, Electron 44.7.2, Playwright 1.64.1, Pi Durable/Pi AI/Chord 1.2.0.

| Gate | Command | Observed |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | pass (lockfile unchanged) |
| Typecheck | `pnpm typecheck` | pass |
| Tests | `pnpm test` | pass |
| Smoke | `pnpm smoke` | pass |
| Build | `pnpm build` | pass |
| Bundle check | `pnpm bundle-check` | pass |
| Docs | `node scripts/check-docs.mjs` | pass |
| Real Electron E2E | `pnpm e2e:isolated` | pass |

Exact counts, artifacts and the frozen commit SHA for each gate are recorded in
the run log section below.

One intermediate Electron run failed a single racy assertion (`running` tool
status in the scenario above). It was not a product defect and the assertion was
replaced with the deterministic Engine-boundary proof described below; no
existing assertion was deleted or relaxed.

## Default test discovery (Step 6)

`package.json` `test` now globs the five capability directories in addition to
the existing suites:

```sh
pnpm exec tsx --conditions=development --test packages/contracts/src/*.test.ts apps/engine/src/*.test.ts \
  apps/engine/src/memory/*.test.ts apps/engine/src/actions/*.test.ts apps/engine/src/skills/*.test.ts \
  apps/engine/src/activity/*.test.ts apps/renderer/src/memory/*.test.ts \
  apps/renderer/src/features/actions/*.test.ts apps/renderer/src/features/activity/*.test.ts
```

Per-directory results in the integrated tree:

| Directory | Passing tests | Note |
| --- | --- | --- |
| `apps/engine/src/actions/` | 45 (43 + 2) | Recorded prerequisite total was 47. |
| `apps/engine/src/skills/` | 35 (29 + 6) | Matches the recorded total. |
| `apps/engine/src/activity/` | 12 | |
| `apps/renderer/src/features/actions/` | 2 | |
| `apps/renderer/src/features/activity/` | 5 | |

Activity totals 17 (12 + 5), matching the recorded figure. The Actions figure is
reported as measured, not as the recorded 47: `git diff origin/main` over
`apps/engine/src/actions/` shows only an import-line change in `domain.ts` and
`extension.ts`, so no prerequisite test was deleted, skipped or weakened. The
discrepancy is a baseline bookkeeping difference, not lost coverage.

Two pre-existing assertions legitimately changed with the feature: the
authorized tool allowlist in `workspace-tools.test.ts` and `memory.spec.ts` now
includes `propose_text_action` alongside the unchanged read/memory tools. Both
files keep their forbidden-tool and revocation expectations.

## New connected Engine tests

`apps/engine/src/capabilities-integration.test.ts` (default discovery) uses the
real Harness/SQLite and a synthetic offline provider:

- Proposal ToolTask resolves the native caller to the correct root, newly
  created and post-restart restored public conversation; a decision for another
  conversation or a wrong digest is rejected.
- Concurrent identical approvals produce one durable operation; a repeated
  approval after restart does not change the target inode.
- Model-fabricated `approve_action` returns `not available`; extra proposal
  arguments return `invalid_request` and write nothing.
- Native `skills_list`/`skills_read` respect disabled state, persist across
  restart, invalidate on file replacement and cannot invoke `shell`.
- Skills-only private history plus a removed configuration root still blocks HTTP
  `openAgent`/`startEngine` before listening.
- A durable `executing` intent seeded at the crash boundary reconciles to
  terminal `uncertain` with no file created; a valid expired proposal fails
  `stale`; a revoked grant yields `failed` with no file created.
- Private v5 rejects unknown operations, approval fields inside Skill settings,
  extra attachment fields and non-enumerated error codes.

## Review fix: stranded approved intent (P1)

Owner review of head `a55fa15` required changes: after `capabilities.decide` commits
`proposed -> approved`, a crash before `actions.execute` claims `executing` left a
persisted `approved` record that startup recovery correctly refused to execute and
that the panel offered no way to resolve — a permanently pending approval.

Resolution, keeping the fail-safe rule that recovery never auto-executes an
`approved` intent:

- New canonical `ActionResumeSchema` (immutable proposal UUID + conversation UUID +
  proposal digest, no decision field) and private v5 operation `action_resume`,
  allowlisted in Engine, Electron main and preload exactly like the existing
  capabilities.
- `createActionService(...).resume(input)` re-derives the record from durable state,
  rejects a mismatched digest with `conflict` and an unknown binding with
  `not_found`, and then calls the **same** single-claim `execute` path. Expiry,
  current canonical workspace grant, parent/target identity, baseline fingerprint
  and approval lifetime are all revalidated there, so a repeated or concurrent
  resume cannot write twice. A record that is still `proposed` has no consent and is
  refused with `approval_required`.
- `ActionReview` gains an optional `onResume`, rendered only for `approved` records;
  Deny/Approve remain disabled for every non-`proposed` status. The panel reports an
  unknown reply as unverified and never repeats the decision.
- Startup `pendingRecovery()`/`reconcile()` are unchanged: they still select only
  `executing` records, so no recovered approval is ever executed automatically.

Evidence for this fix:

| Check | Result |
| --- | --- |
| Connected Engine `capabilities-integration.test.ts` "a durable approval whose execution never started requires explicit owner resume and never replays" | pass — durable `approved` seeded with no execution claim, cold reopen leaves zero file, wrong digest `conflict`, foreign conversation `not_found`, explicit resume `applied`, duplicate resume and cold reopen keep the same inode, `proposed` record refused `approval_required` with no file |
| Connected Engine "stranded approvals fail closed when expired or when the workspace grant is revoked" | pass — expired approval resumes to `stale`/`expired`; grant-revoked approval resumes to `failed`/`policy_denied`; neither creates a file |
| Renderer `ActionReview.test.ts` "an approved record offers explicit owner re-confirmation only when the parent wires it" | pass — resume affordance appears only for `approved` with a wired handler, Deny/Approve stay disabled, and no other status offers it |
| Real Electron "a durable approval whose execution never started requires explicit owner resume in Desktop" | pass (`pnpm e2e:isolated`, 40/40) — `approved` shown after full restart with Deny/Approve disabled and no file on disk; clicking **Resume approved change** yields `applied` with the exact content; after another restart the status stays `applied`, the affordance is gone and the inode is unchanged. See `screenshots/11` and `screenshots/12` |

## Real Electron E2E

`tests/desktop/capabilities.spec.ts` adds nine scenarios in the actual Electron
window with the real Engine utilityProcess, Pi Durable Harness, SQLite and the
deterministic offline streaming/function-call provider:

1. Actions proposal preview → approve → creation; replace; deny; restart keeps
   the applied inode and never creates the denied file.
2. Changed target fails `stale` with owner bytes intact; a removed grant makes a
   later approval `failed` and writes nothing; the model has no approval tool.
3. Skills default OFF → owner enablement → real model `skills_list`/`skills_read`
   → persisted ON/OFF across restarts → replacement invalidates identity.
4. Provisional generation distinguishable from committed text; reload reattach;
   conversation switch without cancellation; committed answer replaces provisional.
5. Lost private decision reply reconciles to `applied` without a second write.
6. Valid native `executing` intent (seeded only after real shutdown) and a valid
   expired proposal stay non-executable in Desktop.
7. Skills history is private: disabled Skill + removed root still makes
   unauthenticated `startEngine` reject.
8. A genuinely dropped private frame triggers a new attachment and snapshot
   resync; restart recovers the held generation.
9. Real native tool status and safe name arrive over private IPC without
   arguments, credentials, prompts or absolute paths in the payload.
10. A durable `approved` record with no execution claim (seeded only after real
    shutdown) writes nothing on reopen, is resolved by the explicit owner
    **Resume approved change** action, and never replays on a further restart.

A real local file read can finish between 150 ms activity polls, so the Electron
scenario asserts the deterministic `completed` status and the presence of a real
projected tool entry rather than racing for the `running` frame. The `running`
transition is proven deterministically against a genuinely held native ToolTask
(with real output/detail writes) in
`apps/engine/src/activity/activity.test.ts`, which also asserts the subsequent
`completed` status for the same allowlisted tool name.

Assertions in the existing suites were scoped, not weakened: `getByRole('status')`
and `getByRole('listitem')` are now bounded to the original connection status and
`Conversation history` list, because the activity view adds a status region and a
tool list of its own. All prior memory, conversation, recovery, security,
keyboard/media/layout and lifecycle scenarios remain.

## Security and recovery analysis

- Read authority is never write consent. Approval binds proposal UUID,
  conversation UUID and the full proposal digest including canonical workspace
  identity, parent identity, original fingerprint and preview digest.
- No approval or execution capability reaches the model, a Skill, HTTP or the
  renderer beyond the exact private decision payload.
- Skills metadata, `allowed-tools` and prose confer no tool, network, shell or
  filesystem authority; unsupported metadata is rejected and no script runs.
- The sticky `wivyn.skills.history` marker is written before model configuration
  and is never cleared by disabling Skills, removing the configured root or
  restarting keyless, so retained Skill-derived history cannot become reachable
  through the unauthenticated diagnostic.
- An IPC acknowledgement is never treated as a filesystem result. Executing
  intents reconcile by observing target identity and digest; anything else is
  terminal `uncertain` and requires manual inspection.
- Activity payloads carry only allowlisted tool names, statuses, bounded
  provisional text and request outcomes. Known private roots and the configured
  credential are redacted from visible text as defense in depth.

## Run log

All gates below were executed on the frozen integration commit
`821976bec551659b3ac1378aa0d792a2bb9f72c9` (branch
`feat/p1-004d-integration`, based on merged `main` `43ff8ec`). Working tree was
clean when the Electron run started.

| # | Command | Result | Observed output |
| --- | --- | --- | --- |
| 1 | `pnpm install --frozen-lockfile` | 0 | Lockfile up to date; no dependency added or changed |
| 2 | `pnpm typecheck` | 0 | contracts, engine, renderer, web, desktop and `tests/desktop` all pass |
| 3 | `pnpm test` | 0 | 273 tests, 273 pass, 0 fail; plus 20/20 script tests |
| 4 | `pnpm smoke` | 0 | "API smoke passed. Health, not configured agent, validation, CORS, Host, body limits, and loopback binding verified." |
| 5 | `pnpm build` | 0 | contracts, engine, renderer, web and desktop (`main.js` + `main-e2e.js`) build |
| 6 | `pnpm bundle-check` | 0 | pass |
| 7 | `node scripts/check-docs.mjs` | 0 | "Documentation check passed: 59 Markdown files, 238 local links." |
| 8 | `pnpm e2e:isolated` | 0 | 39 passed (1.4m), 0 failed, 0 retries |

`pnpm test` breakdown: the capability directories contribute the 45/35/12/2/5
counts in the table above; the remaining tests are the pre-existing contracts,
engine, memory, automatic-integration and script suites. No test file was
skipped, filtered or marked todo.

Electron run 8 environment (`isolated-environment.json`): macOS `darwin`/`arm64`
host, OrbStack Docker `linux/aarch64`, local Unix-socket daemon, non-root
Electron under Xvfb, container `wivyn-e2e-b2b60123-c7b0-488f-aa52-08a82bb2ecd4`.

Artifacts retained locally (not committed; `e2e-artifacts/` is gitignored):
`e2e-artifacts/run-T8xuap/` contains `build.log`, `electron.log`,
`environment.json`, `test-results/desktop-report.json` (39 specs, all ok),
142 Playwright trace archives across the capability scenarios, and the full
HTML report under `playwright-report/`. Inspect with:

```sh
pnpm exec playwright show-report e2e-artifacts/run-T8xuap/playwright-report
pnpm exec playwright show-trace e2e-artifacts/run-T8xuap/test-results/desktop/<scenario>/trace-1.zip
```

Hosted CI uploads the same `test-results/` and `playwright-report/` through the
existing `electron-desktop-e2e` artifact.

### Hosted CI

Draft PR [#51](https://github.com/Yeman-sker/Wivyn/pull/51) ran the repository
workflows on commit `79c8ac9` (integration commit `821976b` plus evidence):

| Job | Run | Result |
| --- | --- | --- |
| `docs` | [38782365267](https://github.com/Yeman-sker/Wivyn/actions/runs/38782365267) | pass (6s) |
| `verify` | [38782365328](https://github.com/Yeman-sker/Wivyn/actions/runs/38782365328) | pass (2m29s) — `pnpm test` 273 tests / 273 pass / 0 fail, 20 script tests / 0 fail, `pnpm smoke` passed, docs check passed with 59 files and 238 links |
| `desktop-e2e` | [38782365328](https://github.com/Yeman-sker/Wivyn/actions/runs/38782365328) | pass (3m39s, `xvfb-run -a pnpm e2e:desktop`) — "39 passed (2.8m)" |

The hosted Linux result is independent evidence for the same 39 scenarios that
the local OrbStack/Xvfb run exercises. Neither run used a real provider key, a
user session or a private SQLite store.

### Review-fix run log (post-review head)

After the review fix, the same gates were re-run on commit `99e841e` (the fix
`cbb972a` plus a test-only screenshot-scroll change):

| # | Command | Result | Observed output |
| --- | --- | --- | --- |
| 1 | `pnpm typecheck` | 0 | pass |
| 2 | `pnpm test` | 0 | **276** tests, 276 pass, 0 fail; plus 20/20 script tests |
| 3 | `pnpm smoke` | 0 | pass |
| 4 | `pnpm build` | 0 | pass |
| 5 | `pnpm bundle-check` | 0 | pass |
| 6 | `node scripts/check-docs.mjs` | 0 | pass |
| 7 | `pnpm e2e:isolated` | 0 | **40 passed (1.5m)**, 0 failed, 0 retries, environment `wivyn-e2e-6b1d134e` class container |

Default tests grew from 273 to 276: two connected Engine recovery cases and one
renderer affordance case. Electron scenarios grew from 39 to 40 with the stranded
approval journey. The 39 previously passing scenarios are unchanged and still
pass; no assertion was removed or relaxed. An intermediate run of the same suite
also passed 40/40.

Artifacts for this run: `e2e-artifacts/run-Sz0xDc/` (40 specs all ok in
`test-results/desktop-report.json`) and `e2e-artifacts/run-CmWVhB/` for the first
fix run.

### Committed synthetic screenshots

These are the actual in-window captures from run 8. They contain only synthetic
prompts, synthetic workspace content, a fake offline key and isolated temporary
paths; no user session, private prompt, real credential or SQLite store.

| File | Scenario state |
| --- | --- |
| `screenshots/01-exact-action-review.png` | Exact proposal preview: path, workspace identity, expiry, before/after text, full diff, Deny/Approve |
| `screenshots/02-applied-and-denied-after-restart.png` | `applied` replacement and `denied` proposal after full app restart |
| `screenshots/03-lost-decision-reconciled.png` | Lost private decision reply reconciled to `applied` with unchanged inode |
| `screenshots/04-uncertain-and-expired.png` | Terminal `uncertain` interrupted intent and `stale: expired` proposal, both non-executable |
| `screenshots/05-skills-panel-disabled.png` | Skills & actions panel: discovered Skill, provider disclosure, disabled state |
| `screenshots/06-native-skill-read.png` | Committed answer produced by real native `skills_list` + `skills_read` |
| `screenshots/07-provisional-generation.png` | Provisional assistant text marked non-final while generation is held |
| `screenshots/08-committed-replaces-provisional.png` | Committed transcript answer with no residual provisional state |
| `screenshots/09-dropped-frame-resync.png` | Reattach after a genuinely dropped private frame, showing the newer native frame |
| `screenshots/10-native-tool-activity.png` | Safe tool name and `completed` status with no arguments or diagnostics |
| `screenshots/11-stranded-approval-before-resume.png` | Durable `approved` record after restart: Deny/Approve disabled, zero bytes on disk, explicit **Resume approved change** affordance |
| `screenshots/12-resumed-once-after-restart.png` | After resume and a further restart: terminal `applied`, no resume affordance, unchanged inode |

![Exact action review](screenshots/01-exact-action-review.png)

![Provisional generation](screenshots/07-provisional-generation.png)

![Skills panel](screenshots/05-skills-panel-disabled.png)

![Stranded approval](screenshots/11-stranded-approval-before-resume.png)

## Reviewer-identified follow-ups (not fixed here, by design)

Owner review flagged two non-blocking scalability trade-offs. They are recorded
rather than fixed, because both would expand P1-004D into a storage/transport
redesign that the frozen contract assigns to follow-up Issues:

1. `ProjectionSource.recentRequestIds` loads and maps the full per-conversation
   admissions ledger on every native activity frame before taking the last
   `ACTIVITY_LIMITS.requests` (16) identifiers. Bounded output, unbounded lookup
   work as history grows.
2. The capability panel refreshes Skills and Actions every 500 ms by bounded
   polling. Correct but not event-driven, and it re-reads the full proposal list.

Both are acceptable for small v1 histories. Any fix needs an indexed or cached
identifier window and an Engine push signal, plus a measured large-history
baseline — separate scope with its own Issue.

## Known limitations

- No exactly-once filesystem guarantee and no hostile-filesystem race protection;
  the existing stable-owner-controlled-tree assumption still applies. Power-loss
  durability is not claimed.
- Interrupted attempts may leave `.wivyn-action-<uuid>.tmp` staging files that
  require manual cleanup while the Engine is stopped.
- No historical activity event replay or durable activity log; gaps, overflow,
  native watch replacement and transport failure resynchronize from a fresh
  snapshot only.
- No arbitrary Skill script execution, resource reads, marketplace or install.
- No Windows certification, no packaged/signed release, and no native macOS IME
  or screen-reader accessibility certification. Linux/Electron-under-Xvfb does
  not certify native macOS platform integration.
- Only `create_text`/`replace_text` exist; there is no shell, delete, move or
  arbitrary code execution.
- Action proposals are bounded at 128 per Session with no eviction, and at most
  32 Skill enablement identities are retained; retention design is a follow-up.
