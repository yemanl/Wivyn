# P1-006A Routines evidence — Issue #64

Refs #62. Base `f51d7d330a736e0d44f68d37ad856f2c984bd61d`, fetched from main after
owner review and merge of Stage 0 PR #68. Independent worktree/branch:
`Wivyn-p1-006a` / `codex/p1-006a`. Changes stay in the three A-owned directories.
No sibling branch cherry-picks or production entrypoint/contract/lockfile changes.

## Delivered module and acceptance mapping

| #64 acceptance | Evidence |
| --- | --- |
| Native proposal → owner exact confirmation → reservation → synthetic B admission | `extension.test.ts`: real native ToolTask and loopback SSE provider; only proposal tool available, owner confirms through private service, then a synthetic B calls authority and creates a hidden Conversation in one native Tx. `service.test.ts`: real SQLite admission adapter calls authority inside the same native Tx as hidden Conversation creation |
| No execution from unconfirmed/expired/changed previews | Empty reads/native tool have no Routine/task; expiry boundary, wrong digest/revision, superseded proposal, unknown/cross-origin and strict DTO refusals |
| Crash identity and concurrency | Reservation commit rolls back watermark/catalog/events together; faults before B commit, inside B after authority and after B commit/before ACK; graceful reopen, parallel wake, rollback and same IDs/hash; native safe ToolTask replay returns original proposal |
| Time rules | Pure and persisted NY gap/fold, Lord Howe half-hour, Shanghai, weekday sets; arithmetic centuries; 60-minute exact boundary vs +1ms, cross-day sleep aggregate, clock rollback; once terminal miss/settle |
| Pause/edit/run-now races | Independent owner commit wins before B; admitted immutable content survives later edit; pause cancels pending, resume skips paused interval, explicit run-now in paused once preserves cadence and durable retry |
| Slots and authority | Six routines through synthetic B's four slots, attention holds until closed, rotating passes; capacity/provider/connection/revocation reasons, 30s suppression, all 121 bounded evaluations, grace expiry, original ceiling excludes newly added grants, nested routine tools rejected |
| Persistence/private/error bounds | Read absence creates no state/commit; first-write marker atomicity, sticky history and corruption refusal; immutable row/digest consistency; missing/corrupt mappings/unknown origin and changed admission payload fail closed |
| Inbox recovery | Persisted events without listener, stable IDs, sequence paging across reopen; authenticated bounded catalog pages, empty filtered page with next, high-water, tamper/filter/expiry refusal |
| Controlled UI | Static React markup and callback tests: escaped text, exact confirmation binding, labels/native weekday controls, pending/error, expired/superseded/busy guards, modification requires new preview |

Implementation details and D wiring checklist are in the
[Engine module README](../../../apps/engine/src/routines/README.md) and
[Renderer README](../../../apps/renderer/src/features/routines/README.md).

## Verification

Environment: macOS arm64, Node **22.22.3**, pnpm **10.6.0**; installed Pi
Durable/Pi AI/Chord **1.2.0**, Temporal **0.5.1**. Tests use synthetic content,
loopback providers, temporary native SQLite and a synthetic B admission adapter.

| Gate / actual command | Result | Log |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | Exit 0, lockfile unchanged | [install](install.log) |
| `pnpm exec tsx --conditions=development --test apps/engine/src/routines/*.test.ts apps/renderer/src/features/routines/*.test.ts` | **25/25**, no skips/failures | [module](module-tests.log) |
| `pnpm typecheck` | Exit 0, all workspaces + Desktop tests | [typecheck](typecheck.log) |
| `WIVYN_DATA_DIRECTORY=<fresh synthetic temp directory> pnpm test` | Exit 0: **360/360 core + 20/20 scripts** | [full tests](test.log), [exit](test-exit.txt) |
| `pnpm smoke` | Exit 0 | [smoke](smoke.log) |
| `pnpm build` | Exit 0 | [build](build.log) |
| `pnpm bundle-check` | Exit 0 | [bundle](bundle-check.log) |
| `node scripts/check-docs.mjs` | Exit 0 | [docs](docs.log) |
| `pnpm e2e:isolated` | Exit 0: **46/46 actual Electron**, no retries/skips | [command + output](e2e-command.log), [summary](electron-summary.json) |
| `git diff --check` | Exit 0 | Reviewed before commit |

Default root tests do not discover A's new directories yet; the explicit module
command is mandatory until D updates shared scripts. Core/root tests and the
Electron baseline cover the unchanged production entrypoints; subsequent module
validation/tests do not change those entrypoints. Final module tests and
TypeScript verification cover the final A source.

Isolated run `e2e-artifacts/run-NforCC`: OrbStack Linux/aarch64 + Xvfb,
Electron **44.7.2**, embedded Node **24.21.0**. Non-root/sandboxed, runtime network
disabled; private display/IPC, no host mounts or native GUI. Container and per-run
image tag cleanup succeeded. Full screenshot/trace/HTML/JSON artifacts remain in
that ignored directory; committed summary and command output are bounded evidence.
This is existing Desktop regression evidence, **not a mounted Routines E2E claim**.

Final logs normalize trailing whitespace only. Intermediate root logs retain failure/summary excerpts with unrelated passing test bodies omitted; failures are not reported as passes:

- [First root run](test-before-build.log): 360 core tests passed; one script guard
  failed because a fresh worktree had no compiled contracts `dist`. Building
  contracts/all workspaces resolved that prerequisite.
- [Interrupted run](test-interrupted.log): 360 core tests passed; the 60-second
  tool command timeout interrupted scripts, so no successful overall exit is
  claimed. Its local synthetic lifecycle data left a lock.
- [Following root run](test-after-timeout.log): 360 core / 19 scripts passed; the
  lifecycle launch was correctly refused by that retained lock. No lock was
  removed or bypassed. Final verification used a newly allocated synthetic
  `WIVYN_DATA_DIRECTORY`; it passed and its temporary data was cleaned up after
  successful shutdown. The ignored worktree `data/engine.lock` remains untouched.
- During module development a test fixture initially omitted `await` on the
  native storage opener; a strict summary projection and stale occurrence view
  comparison also needed correction. Final recorded 25/25 includes those fixes,
  immutable payload checks and deterministic pause/admission race fixtures.

There are no unresolved required validation blockers. Root script discovery and
production wiring remain explicitly assigned to D by #64, rather than changes
outside A's file boundary.

## Limits

A is not registered in production Engine/IPC and the UI is not mounted. B/C are
synthetic frozen-port adapters in tests only. Existing Electron baseline is
separate from new feature acceptance; D owns full mounted journeys, dispatch
budget/current-permission enforcement, HTTP privacy races, native lifecycle wakes
and notifications. No automatic MCP connection, extra runtime/database, daemon,
provider credential or private data is introduced. Existing Pi packages stay
1.2.0 and Temporal 0.5.1.

Native persistence tests use transaction faults and graceful close/reopen, not
SIGKILL/power-loss or ownership-lock reclamation. History, identity catalogs and
events grow without retirement. No performance/billing/secure-erasure/native
macOS tray/sleep/IME/screen-reader or Windows certification claim.
