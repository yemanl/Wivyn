# Engine Inbox (P1-006C / #66)

Reusable module; D #67 now supplies production bootstrap/private v7 registration.
Factory: `createInboxService(InboxModulePorts)` in [index.ts](index.ts). Uses only
the existing Harness and native Session document families, never raw SQL, another
database, Activity or a renderer listener.

## Native state and delivery

`wivyn.inbox.manifest` holds a durable random HMAC key, catalog count, per-source
consumed-through, resident/notification desired settings, notification scan position
and sticky privateHistory=true. `wivyn.inbox.item` family members are keyed by
public event UUID, also used as item UUID. They hold bounded InboxItem metadata,
source/payload fingerprint and pending/claimed/sent/failed notification attempt.
`wivyn.inbox.catalog` holds at most 32 append-only UUIDs per numbered page.
Counts/sequences are safe integers. Event IDs must be globally unique across both
journals; conflicting reuse refuses the entire page.

Each source page is validated, including ordering/through and public task/result
bindings. One coordinated native commit appends new items, deduplicates replay
and advances consumed-through. Failure halfway rolls back the entire page. Empty
reads/reconcile/default-OFF settings create no documents. First item or enabled
setting creates the manifest/sticky marker in the same commit. Read/hidden/disable
operations never clear history.

Reconcile is explicitly called: no timer, listener or progress API in the factory.
It processes at most 32 pages of 32 events per source plus 32 notification candidates
per call. D must call it at startup, on commit hints and periodically while running,
including follow-up passes for backlog. Hints alone cannot cover lost signals.
Journals cannot retire facts in V1. Disk history/native caches grow; no unlimited
storage or performance claim.

## Read surface

- page({hidden,cursor?,limit}) defaults to 16, maximum 32. A signed cursor freezes
  membership high-water for 15 minutes and binds this store/hidden filter. Each call
  scans at most 32 positions; an empty page may have next. Mutable read/hidden flags
  are current, not MVCC. Refresh first page after writes.
- get({itemId,conversationId?}) returns bounded detail metadata. Optional origin
  mismatch and unknown IDs both return not_found. The private Session has one
  owner; D still authenticates owner/frame/URL at IPC.
- result(binding) fetches TaskResult on demand and revalidates its public binding.
  page never carries answers/instructions/native IDs/raw diagnostics.
- target(binding) returns a tagged public target. It neither marks read nor approves,
  retries, references a model or writes files. D reauthorizes current destination
  state through existing Action/Routine/task flows.
- decide({itemId,read,hidden}) is an idempotent desired-state write. Frozen DTOs have
  no revision field: extra revision fields reject as invalid_input. Last serialized
  desired state wins; destination approvals retain their own revisions/digests.
- settings()/setSettings() persist explicit opt-ins; apply forwards committed
  settings to ResidentAdapter. If apply fails, durable intent remains; D displays
  failure and reapplies settings on startup/reconnection. No automatic connection.
- hasInboxHistory(harness) validates the read-only marker and fails closed. D adds
  it to startup/dynamic/post-snapshot HTTP checks and supplies the SAME existing
  first-private-write coordinator used by HTTP admission. C registers no HTTP API.

InboxError exposes frozen ProactiveError codes only. Infrastructure failures become
runtime_unavailable, malformed persisted facts corrupt_store, identity reuse
conflict. Unknown bindings never fall back to root.

## Notification semantics

Notifications are independent of resident mode, default OFF. With explicit ON,
reconcile scans candidates and atomically advances its scan position while claiming
an unread/visible pending item BEFORE calling NotificationAdapter with fixed generic
literals. Receipt writes sent/failed; sent means local adapter acceptance only.
Read/hidden candidates are skipped. Neither OS receipts nor clicks change read
state. A claim-before-send crash may lose a hint; send-before-receipt leaves claimed
with unknown delivery. Claimed attempts are never automatically resent. Existing
Inbox delivery and future items remain available if OS sending fails.

## Synthetic tests

`inbox.test.ts` opens real pinned Pi Durable 1.2.0 / Node SQLite. Source journals are
synthetic committed native documents; TaskSummary/TaskResult peer reads are synthetic
adapters, not B production code. Tests cover 105 facts, native reopen, page replay,
atomic rollback, persistence, cursor forgery/store/filter/expiry, failed task and
blocked/missed routine navigation facts, provisional refusal, corrupt data and both
notification crash windows. No Activity or renderer exists in those tests.

Run from root; default test discovery now includes these suites:

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/inbox/*.test.ts apps/renderer/src/features/inbox/*.test.ts apps/desktop/src/resident/*.test.ts
```

[Evidence and Integrator wiring](../../../../docs/evidence/p1-006c/README.md).


## D production delivery binding (#67)

Production `agent.ts` binds this service to the same Harness and coordinator. `delivery.ts` merges real B task/result events and existing committed Action proposal facts into paged native journal records; A supplies its existing event port directly. A bounded Engine wake reconciles C at startup and while no Renderer exists. The source cursors/dedupe remain recoverable after missed hints or restart.

Private v7 `inbox_get` re-fetches saved itemId and reauthorizes current result/task/routine/proposal/Action targets. Opening never marks read or approves. Main binds generic notifications and desired settings to existing adapters; claim semantics remain unchanged. Inbox/delivery/settings markers join startup/dynamic HTTP exclusion. All module suites now run in default `pnpm test`; [production and mounted Electron evidence](../../../../docs/evidence/p1-006d/README.md) distinguishes native integration from OS simulations.

## Unread projection (Issue #91)

`filteredPage({hidden?,unreadOnly?,cursor?,limit?})` uses the same scanner and native
rows as `page`. Defaults are false/false/16. It selects exact hidden state and,
when requested, current unread state. Both paths visit at most 32 catalog positions
per call and return at most the limit (maximum 32), keeping catalog order and
allowing empty continuation pages. The new signed v2 `inbox-filtered` cursor binds
both filters, store/key, high-water, position and the existing 15-minute expiry;
it cannot be exchanged with legacy v1 cursors. Native formats are unchanged.

Membership stays fixed while flags remain current: refresh from the beginning
for new events or changed flags behind the cursor. Reads create no documents or
privacy markers and do not consume notifications or change decisions. Default
native tests instrument actual catalog snapshot calls over 101 mixed-state facts,
exercise all four filter pairs, empty 32-position prefixes, append/high-water,
mutable-state refresh, close/reopen, signature/filter/store/protocol/expiry failures
and legacy traversal. Production private v10 delegates only to this read through
`../inbox-filter-service.ts`. [Acceptance and execution limits](../../../../docs/evidence/issue-91/README.md).
