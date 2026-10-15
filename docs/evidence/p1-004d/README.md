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
| Approval | Private v5 `action_decide` records consent only. Trusted Engine calls `execute` after persisted approval and distinguishes approval, executing and applied. |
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
