# P1-006B task lifecycle handoff (#65)

Base: `f51d7d330a736e0d44f68d37ad856f2c984bd61d` (latest fetched main at start).
Owner review on PR #68 at 2026-10-16 05:06:56 UTC explicitly passed the second
review; merge at 05:07:20 UTC closed #63. Worktree `Wivyn-p1-006b`, branch
`feat/p1-006b-task-lifecycle`. Refs #62. Owner review is requested for this PR;
no merge, release, production registration or sibling-module work is included.

## Delivered module and production boundary

`createTaskLifecycleService` is exported by the existing Tasks module index. It
composes the frozen TaskModulePorts with the installed Pi Durable 1.2.0 Harness.
It provides `admission` (RoutineTaskPort), `history` (TaskHistoryPort), `delivery`
(DeliverySourcePort for source=tasks), `budget` (DispatchBudgetPort), owner
`admit/archive/closeAttention`, and the legacy-shaped `create/list/get/cancel`,
`observation/resolveNative` methods. `initialize`, `reconcile`, `start`, `dispose`
are explicit Engine lifecycle calls; factory construction starts nothing.

**Module budget interfaces and actual synthetic dispatch adapters pass. Production
provider/tool budget wiring is NOT complete.** D must replace the current legacy
service wiring, install the real dispatch attribution/guards, register private
v7, mount the controlled history/result components and exercise the connected
journeys. The old factory remains wired in production until D replaces it; it
retains its historical 64-row limit. This PR does not claim that existing Desktop
users already have paged history or production network metering.

The old service's native inspection/finality helpers are shared with the successor
rather than implementing a second final-answer/recovery interpretation.
`hasBackgroundTaskHistory` now also validates and recognizes the successor's
sticky manifest. No SQL, Storage escape hatch, second Harness, runtime, database,
new dependency, shared contract edit, lockfile edit or global entrypoint edit.

## PR #71 P1 review corrections

- [Unbound admission](https://github.com/Yeman-sker/Wivyn/pull/71#discussion_r4295619324):
  accept A-shaped `reserved/null` and `blocked/null`. Authority binding stays in
  B's native admission transaction. Tests cover both rollback points (authority
  denial and failure after both modules' writes), four-slot capacity release,
  immutable payload/identity conflicts, and lost-ACK reconciliation/retry after
  reopen. Mutable status/reason do not cause a false immutable conflict.
- [Exact-tool charge boundary](https://github.com/Yeman-sker/Wivyn/pull/71#discussion_r4295619339):
  derive the tool from the verified native ToolTask and check its current ceiling
  in the charge transaction. Real synthetic native dispatch tests revoke only
  that tool after `allowed` succeeds. First execution, nested execution and safe
  execute recovery all deny without entering the revoked implementation; no
  denied tool charge is added, and stopped state survives reopen. Normal HTTP
  retry and safe recovery charging remain covered. Native abort joins running
  invocations, so dispatch denial rejects without awaiting abort; the persisted
  freeze precedes rejection and closure still requires stopped proof.
- Before the fix the targeted regression had **1 pass / 5 failures**; after the
  fix all six targeted cases pass. Earlier verification files below describe the
  initial submission. The separate [review-verification.json](review-verification.json) and `review-*.log`
  files record checks on this review correction, including the discovered abort
  join deadlock and the TypeScript narrowing correction during verification.
- Final review checks: **37/37** Tasks/components, **381/381** core, **20/20**
  scripts, typecheck, smoke, build, bundle and docs pass. A fresh isolated
  Electron run passes **46/46**, with zero skips/flaky, using local OrbStack
  Linux/aarch64 + Xvfb. New v7 journeys remain unmounted, as in the initial PR.

## Storage and migration evidence

- `storage.ts` retains v1 `wivyn.tasks` byte-for-byte as migration evidence. An
  absent legacy/manifest read creates neither marker; a present empty legacy
  registry remains private. Invalid old registry, binding or new manifest fails
  closed. Migration is one native commit, with at most the existing 64 old rows.
- The new version-2 manifest holds four active UUIDs, a durable random cursor key,
  store UUID and safe integer catalog/event counts. Complete per-task records,
  public task/origin-request/native/occurrence indexes, 32-entry catalog pages,
  origin catalogs (for bounded legacy list compatibility), result documents and
  32-event journal pages are Session document families.
- Records retain original content, IDs, native binding, permissions, answer,
  cancel and uncertainty state. Record positions, direct catalog membership,
  native ownerless/non-fork binding, identity links, active membership and receipt
  counter consistency are checked on lookup. Archives never remove any evidence.
- Terminal legacy execution accounting is null. Active legacy rows receive one
  default FUTURE allowance (`scope=since_upgrade`) and absolute deadline at the
  migration commit. Restart does not reset it; historical usage remains unknown.
  Missing old creation/settlement/commit times remain null. Native source metadata
  is read only where genuine committed tool receipts exist.
- `lifecycle.test.ts` generates real SQLite with the retained v1 factory and real
  synthetic provider: committed answer, running native input, keyless queued
  reservation, cancelled row, attention row and exact permission bindings.
  A thrown callback after the migration operation rolls back rows/indexes/marker;
  repeated migration and keyless close/reopen preserve all old row values. No
  provider request occurs on keyless recovery. No database fixture is committed.

## 100-task and history evidence

The test named `100 real completed tasks plus 101st` calls the successor's real
`create/get` path 101 times sequentially with actual native input/answer execution.
It asserts 101 provider sends, task 1's committed answer/result, and zero extra
sends for the old request after archiving. Changed content or changed task UUID
with the same request conflicts. It then creates another task during paging and
proves the existing cursor excludes that new member. The first archived task is
still directly addressable, and the legacy list refuses capacity above 64 rather
than returning a partial list. This is not a raised lifetime constant.

Pages authenticate version/store/filter/high-water/position/15-minute expiry via
HMAC-SHA256 and a persisted manifest key. Default size 16, maximum 32. Each call
examines at most 32 catalog entries, so an empty filtered page can have `next`.
Tests archive the first 32 of 33 tasks to demonstrate that exact case. Current
status/archive fields are mutable; membership alone is captured. UI refreshes the
first page after mutation. Tests cover append isolation, restore, cursor tamper,
filter change, expiry, invalid positions and corruption. Summaries carry <=240
UTF-16 units with no split surrogate pair, no full content or answer. Full native
history/document caches and on-disk catalogs grow; no physical cleanup or bounded
whole-process RSS is promised. Native inspection refuses >512 tasks/scope members.

## Results, Inbox facts and attention

Results are created only after the verified native final answer. Stable result
UUID is the public task UUID, in its own result namespace. Web sources come from
schema-valid committed `web_search/web_fetch` receipts, matched to the native
assistant tool call and exact tool name/call ID. Action links come from the
committed `propose_text_action` receipt. Only the safe public URL/label or proposal
UUID crosses the boundary. Answer-text URLs/UUIDs and MCP-shaped output cannot
mint provenance. References are unique and capped at 32. No verified metadata
means sourcesKnown=false; missing commit time stays null. The native reference
regression also keylessly reopens and compares the durable result and journal.

Task terminal/result/attention events append atomically with projected state;
`delivery.events` refreshes the bounded active set before reading durable pages.
A duplicate consumer read returns the same event UUID/sequence. A missing UI or
Activity listener has no bearing on discovery. Event `at` is journal persistence
time, including upgrade discovery, never a fabricated historical completion time.
C must persist its own consumed-through and Inbox mapping before acknowledging.

Attention closure first durably records the owner request and freezes dispatch,
then native-abort-marks the task's conversation and task-owned descendants. It
never implicitly resumes global scheduling. Until all inspected native tasks are
terminal, closure returns not_stopped and keeps its slot. D performs policy-safe
global reconciliation; the same closure request then converges and records the
check time while retaining `needs_attention` and its original reason. Archive has
no effect on live occupancy. A closure request reused for another task conflicts; a reopened owner UI may
continue the same check with a new request UUID without losing the first intent.

Action-capable attention additionally requires the Engine-only `attentionSafe`
callback to inspect/resolve approved/executing Actions in that SAME Tx. Absent or
negative proof refuses closure; this module cannot approve or execute them. A
new attempt needs NEW task AND request UUIDs, `retryOf`, a newly confirmed budget
and current ceiling. The old native scope must be stopped even for a terminal
failed/cancelled row. No old MCP/Action intent is submitted again.

## Budget and dispatch recovery evidence

- Defaults 8 model physical requests / 16 tool executions / 10 minutes; frozen
  maxima/minima apply. Admission creates counters, absolute deadline, last observed
  time and scope atomically with native binding. At most 32+128 receipts per row.
- A native commit checks public/native attribution, current origin and ceiling,
  cancel/stopped state, persistent time/deadline and limit, then increments and
  saves the receipt BEFORE returning. Concurrent reservations serialize in the
  actual Harness. A failed/prevented external effect never refunds a charge.
- Every new physical attempt must use a fresh dispatch UUID, including internal
  HTTP retry, native recovery and safe tool replay. Repeating the same UUID only
  recovers the same immutable receipt, including after stop/restart; it is NOT
  permission to send again. Changed kind/hash/native-task reuse conflicts.
- Budget/permission/deadline denial persists stopped/attention and journal state
  before throwing outside the commit, then abort-marks native work. `allowed` is
  transaction-only: D MUST commit its null denial before throwing at dispatch.
  Do not roll its writes back by throwing inside the calling transaction.
- Tests cover rollback before charge commit, crash after commit/before send,
  concurrent tool charges, multiple model attempts, immutable receipts, native
  attribution mismatch, revocation, exact deadline boundary and restart retention.
- `dispatch.test.ts` uses the actual pinned provider API, injected fetch and native
  GenerationTask attribution with the MODULE budget. First HTTP 503 is retried
  within one stream: two charges before two sends. A safe native tool is held,
  stopped/reopened and recovered: execute runs/charges twice while beforeTool
  runs only once. The following model send is charge 3. This is a synthetic
  adapter test, not the global production provider wrapper.
- `initialize/reconcile` quarantine an observed backward boot clock. Dispatch
  uses max persisted observed time/current time, plus monotonic elapsed time
  while alive. Explicit `recheckDeadlines()` gives D a bounded wake check over
  only the four active slots. Live deadline timers are bounded by the four active slots and
  cleared on observed settlement/stop/dispose; the timer only asks the persistent
  budget to stop. A moving-clock regression distinguishes fresh migration
  timestamps after factory construction from a genuinely backward boot clock. Native finality is refreshed before stop so an already committed
  answer does not become invented attention when no UI observed it.
- Cooperative abort cannot roll back remote effects or forcibly stop a blocked OS
  syscall. Exact elapsed wall time during shutdown with a changed clock is unknown.
  Counts are neither tokens nor billing/refund guarantees.

## Controlled UI

`TaskHistory.tsx` exports PagedTaskCenter and TaskResultView. They receive public
DTOs and callbacks only: paging, detail, archive/restore, reason and owner check,
new-attempt review, committed result, source navigation/reference and persisted
allowance/deadline/since-upgrade disclosure. No timers, counters, transport,
Electron or database code in the components. Text is escaped and wrapping;
buttons and labels retain native keyboard semantics. New-attempt review is hidden
until the old task is terminal or attention has been closed. Reference callback
explicitly supplies untrusted context for a NEW chat request. Root mounting and
new chat identity/provenance handling remain D's responsibility. Static component
checks are not mounted Electron acceptance for these new views.

## Verification

Exact final command outputs are in this directory's `*.log` files and
[verification.json](verification.json). Host: macOS arm64, Node 22.22.3,
pnpm 10.6.0. Pi Durable/Pi AI/Chord 1.2.0, Electron 44.7.2, Playwright 1.64.1.
Only synthetic loopback provider/tool data is used; no real provider credentials,
private conversations or SQLite databases are included. The first full-test
attempt was interrupted by the command tool's 60-second limit; it was rerun as a
background command with an explicit exit-code file, not counted as a pass.
An additional parallel module run hit the old cold-subprocess startup's ~4-second
poll bound while suites shared CPU; only that startup wait was expanded to 20
seconds (all admission/request/answer assertions remain unchanged). A full script
run also observed a temporarily missing verification.json target while evidence
was being written; the target now exists and the final docs/script gate is rerun.
The source-reference fixture initially used a URL blocked by existing Web policy;
changing only the synthetic public test URL fixed it, without relaxing policy.

All final gates, acceptance counts and retained isolated artifact directory are
recorded in verification.json after execution. The isolated Electron baseline
runs the existing 46 real Electron journeys; D still owes newly mounted v7 and
whole-app budget/recovery journeys. No native macOS GUI, Computer Use, bypass
flag, OS tray/notification, native IME/screen-reader, packaging or Windows
certification is claimed. No performance improvement claim is made.

## Integrator checklist

See [INTEGRATION.md](INTEGRATION.md) for the ordered production handoff. Shared
STATUS/ROADMAP/architecture/security updates are deliberately reserved to D per
#62/#65 ownership. These module docs/evidence describe delivered reality.
