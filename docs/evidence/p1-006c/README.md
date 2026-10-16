# P1-006C evidence and handoff (#66)

Parent: [#62](https://github.com/Yeman-sker/Wivyn/issues/62). Prerequisite
[#63](https://github.com/Yeman-sker/Wivyn/issues/63) was closed by
[PR #68](https://github.com/Yeman-sker/Wivyn/pull/68), owner re-review at
2026-10-16T05:06:56Z explicitly passed, merged 2026-10-16T05:07:20Z.
Independent worktree/branch `agent-c/p1-006-inbox-resident` was created from freshly
fetched `origin/main` at `f51d7d330a736e0d44f68d37ad856f2c984bd61d`.
No sibling implementation was imported/cherry-picked. Only C's four owned paths
are changed; shared STATUS/ROADMAP/contracts/lockfile/entrypoints remain D-owned.

## Delivered module boundaries

- [Engine factory and native store](../../../apps/engine/src/inbox/README.md):
  Engine-owned Session families, atomic item/consumption commits, authenticated
  high-water paging, get/result/target, desired-state read/hidden decisions,
  sticky history, persistent settings and notification attempt claims.
- [Controlled UI](../../../apps/renderer/src/features/inbox/README.md): list,
  selected detail/committed result, empty/error/filtered-page continuation,
  read/unread/hide/restore, distinct public target callbacks, explicit new-request
  result reference callback, independent resident/notification controls.
- [Desktop adapters](../../../apps/desktop/src/resident/README.md): explicitly
  constructed lifecycle controller and generic OS notification adapter, injected
  host interfaces, visible capability degradation and resource cleanup.

These modules are not production-mounted. No production Engine bootstrap,
Main/preload, renderer root or sibling module is changed. Default root test globs
do not discover C's new directories: the explicit module command below is required
until D adds shared discovery. No dependency or runtime upgrade.

## Acceptance mapping

| #66 acceptance | Evidence | Integration boundary |
| --- | --- | --- |
| No renderer/Activity required; committed facts, restart/replay no duplicate/lost items | Native SQLite tests: 105 facts, no listener objects, reopen, reset/replay source cursor, membership paging and appended fact exclusion | Synthetic durable journals implement frozen DeliverySourcePort; D binds A/B and existing Actions committed facts |
| Read/hidden durable; repeated/unknown/cross-origin/bad DTO handled | Native reopen, duplicate desired-state decisions, hide/restore, invalid input/extra revision, optional origin mismatch/not_found | Frozen decision has no expectedRevision: explicit desired state, not invented revision protocol; owner authentication belongs to private IPC |
| No provisional result or approval bypass | Running TaskSummary rejects result event; result public binding checked; Action and Routine proposal targets remain distinct even with equal proposal UUID; navigation does not mark read | A/B/Action destination lookup retains current owner/revision/digest/expiry validation |
| Resident default OFF, same Engine on reopen, full Quit and cleanup | Simulated host state machine: default close, explicit opt-in, repeated activation, single shutdown join, before-quit/OS shutdown, sleep/resume, loss of tray, shutdown failure/retry, listener/tray cleanup | Controller has no Engine-start capability; D's showWindow must only restore/recreate window |
| Visible notification/tray degradation; generic notifications independent of Inbox | Simulated unsupported/denied/failed/synchronous failure/lost tray; fixed literals; bounded notification handles; opt-out/dispose suppress pending clicks | Real OS capability supplied by D; show accepted is not OS delivery |
| Notification crash windows are conservative | Real native attempt claim, crash after claim before send, crash after send before receipt, reopen and no automatic resend | Claims may lose a hint; no exactly-once/read receipt promise |
| Native store/controller tests plus real Electron baseline | Explicit module suite and isolated actual Electron baseline below | Component callbacks and fake OS adapters do not certify native platform behavior |
| Empty reads no marker, retained privacy, DTO safety | Empty page/settings/reconcile/OFF leaves absent manifest; hide/disable and reopen retain sticky marker; malformed records/manifest fail closed; summaries omit answers/diagnostics/native keys | D installs marker checks into startup/dynamic HTTP first-private-write coordinator before activation |

Task failure/attention targets use the frozen `attention` tag. Blocked/missed
Routine updates use `routine`; Inbox does not invent reason/detail fields absent
from the frozen DTO. Current detailed disposition is read in the authorized
Task/Routine destination. TaskResult full answer is fetched separately on demand.

## Exact checks

Host macOS arm64, Node **22.22.3**, pnpm **10.6.0**, TypeScript **5.9.3**.
Installed Engine packages: Pi Durable / Pi AI / Chord **1.2.0**, Zod **4.6.7**,
Temporal **0.5.1**, MCP client **2.3.1**. Electron **44.7.2** / embedded Node
**24.21.0**, Playwright **1.64.1** are the pinned baseline.

| Command | Result | Log |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | PASS; no lockfile changes; pnpm reports ignored dependency build scripts | [install](install.log) |
| `pnpm typecheck` | PASS all packages and desktop test types | [typecheck](typecheck.log) |
| `pnpm exec tsx --conditions=development --test apps/engine/src/inbox/*.test.ts apps/renderer/src/features/inbox/*.test.ts apps/desktop/src/resident/*.test.ts` | PASS 20/20 | [modules](modules.log) |
| `pnpm test` | PASS 360/360 core, 20/20 script tests | [test](test.log) |
| `pnpm smoke` | PASS | [smoke](smoke.log) |
| `pnpm build` | PASS; existing dependency PURE-annotation warnings | [build](build.log) |
| `pnpm bundle-check` | PASS frontend secret/runtime and production host fault-selector checks | [bundle-check](bundle-check.log) |
| `node scripts/check-docs.mjs` | PASS | [docs](docs.log) |
| `pnpm e2e:isolated` | PASS actual Electron 46/46, zero flaky/skipped/unexpected tests, exitCode=0 | [isolated build/run output](e2e-isolated.log) |

Initial clean-worktree `pnpm test` ran core 360/360 but failed one macOS guard
script test because it imports built contracts without the development condition
and `packages/contracts/dist/index.js` did not exist yet. No native GUI launched.
After `pnpm build`, the complete command passed 360+20; retained original script-phase
output in [test-before-build](test-before-build.log). No shared script/test was changed.

Isolated run `run-Tx87Gk` used OrbStack local Unix socket, daemon-bound default
builder, Linux **aarch64**, actual Electron under Xvfb with runtime network disabled.
Test report: expected=46, skipped=0, unexpected=0, flaky=0, duration=143153.79 ms.
Container/image were cleaned by the runner. Full screenshots/traces/HTML/JSON
reports remain locally under `e2e-artifacts/run-Tx87Gk/` (ignored, synthetic fixture
only); the committed log records the run. This is the existing actual desktop
baseline, not a mounted C UI journey. Subsequent standalone callback/error guards
were verified by C module tests/typecheck; no production entrypoint imports C.

## Integrator checklist (#67)

1. Open only the existing locked Harness, paused. Before HTTP listen/recovery or
   any dynamic snapshot/admission publication, call `hasInboxHistory(harness)`
   alongside all existing sticky checks. Pass the same private-write coordinator
   to createInboxService. Corrupt/unknown markers fail closed; never clear on hide,
   archive, disable or configuration removal. No new database or owner lock.
2. Bind frozen DeliverySourcePort to A/B append-only committed journals. Include
   existing Action approval facts through their Engine-owned durable journal
   adapter with stable event IDs and owner binding, not an Activity listener or
   provisional tool status. TaskResult/summary reads resolve public identities;
   global event IDs cannot be reused across sources with another payload.
3. Instantiate exactly one Inbox service. After B/A recovery, call reconcile at
   startup, on commit hints, and on bounded periodic/wake passes independent of
   renderer presence. Each call handles up to 1024 events/source + 32 notification
   candidates. Keep periodic follow-up for larger backlog and lost hints; no event
   retirement. Source failures stay visible and retry on later controlled passes.
4. Register existing strict private v7 inbox_page/inbox_decide/resident_get/
   resident_set routes with operation/UUID/sender/size validation, mapping to
   page/decide/settings/setSettings. **Frozen-contract gap:** proactive.ts has an
   inbox_item reply but NO inbox_get request or ProactiveClient item lookup.
   C therefore exposes get/target only inside Engine. D needs an explicitly reviewed
   narrow read-only itemId lookup addition for notification/item detail retrieval;
   do not pretend it is already frozen or use decide as a read. C does not change
   shared contracts. Full result lookup remains result_get. No generic IPC, SQL
   handles or HMAC keys leave Engine.
5. Private settings bridge applies committed desired state to controller.apply
   and notificationAdapter.setEnabled, including initial startup/reconnection.
   Report desired-state-vs-effective platform status independently. Apply failure
   may follow persistence; refresh authoritative settings rather than claim rollback.
   Notifications default OFF in both Engine and Main; do not auto-enable on an OS
   permission callback. Default generic text never includes answers/queries/paths.
6. Bind ResidentHost once over app/current-window/powerMonitor; forward recreated
   window close events without duplicate listeners. Show/reopen only creates a
   BrowserWindow/renderer, never another utilityProcess/Engine. Reconcile existing
   window-all-closed and before-quit handlers with the controller. Tray Open/Quit
   actions must be discoverable; missing/failed/lost tray shows window and closes
   by full Quit. Maintain existing single-instance and Engine-lock policies.
7. shutdownEngine seals admissions/wakes immediately, stops scheduler, joins work,
   disconnects MCP, closes Harness, releases lock, then resolves. Only then app.quit.
   Suspend seals work; resume sends Engine reconciliation hints. OS shutdown is
   best effort, with no sleep execution, auto-start, daemon or automatic reconnect.
8. Inject Electron Notification constructor/isSupported plus truthful platform
   permission information. Resolve clicks by private Engine item lookup AND current
   destination authorization. Route public tags separately to result/attention,
   Routine view, Routine exact proposal preview and Action exact review. Unknown/
   expired/unauthorized targets show a safe failure. Click/open/read never approves,
   resumes file execution, confirms plans or sends to a model.
9. Mount controlled Inbox/ResidentControls outside the existing large capabilities
   panel. Parent loads/validates state, follows empty pages with next, refreshes first
   page after writes, restores Back/focus and preserves selection/drafts. Route
   onNavigate by Engine-reloaded itemId, never renderer-supplied target authority.
   onReference is a deliberate NEW ordinary request with current chat grants,
   displayed untrusted result context, fresh request UUID and existing journal.
10. Add C's three test globs to default discovery. Add actual mounted Electron Inbox,
    keyboard/Back/compact-size/selection/error tests, close-to-resident/reopen same
    Engine, full Quit cleanup and combined result/approval/routine delivery/recovery
    journeys. Update shared STATUS/ROADMAP/security/architecture when connected.
    Run unattended macOS E2E only through `pnpm e2e:isolated`.

## Limits

Native tests use genuine Harness/SQLite and a synthetic durable fact journal;
peer task/result read adapters are synthetic. UI tests render React statically
and inspect callbacks. Resident and OS notification tests simulate injected hosts.
None of those certify real macOS trays, Notification Center/permission prompts,
sleep/wake/shutdown, native IME/screen readers, Windows or packaging/signing.
Linux/Xvfb certifies only the stated Electron baseline. Production connection,
full HTTP privacy races and combined A/B/C recovery remain D's acceptance work.
The frozen v7 missing inbox_get read route is an explicit shared-contract handoff,
not an implemented IPC feature; Engine get/target and controlled UI are ready.

Claimed notifications can be lost or have unknown delivery; no automatic resend,
exactly-once or read guarantee. SQLite uses the existing durability policy; no
power-loss/stale-lock reclamation certification or secure erasure. Catalogs,
identity records, journals and native caches accumulate. No performance claim.
No native macOS GUI, Computer Use, guard override, self-merge, release or deployment.
