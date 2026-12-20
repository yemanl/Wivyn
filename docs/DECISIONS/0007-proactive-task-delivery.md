# ADR-0007: Proactive task delivery contracts and preflight

> **Superseded** Proactive delivery retired under [ADR-0014](0014-v2-architecture.md).

Status: **superseded**. ADR-0014 froze proactive delivery on 2026-10-23 and WIVYN-75 deleted its code on 2026-11-07. Proactive work, if it returns, needs a new ADR. The text below is kept as history.

Original status: proposed for owner review in #63. Refs #62. Base: merged PR #61, `c4bb671`.

## Context

Pi Durable/Pi AI/Chord are installed at 1.2.0. Existing hidden task conversations
share one Engine/Harness/SQLite, but their Session registry is limited to 64
lifetime rows. A request hook is not a physical network-attempt hook. Independent
module development must not invent conflicting identity, scheduling or recovery rules.

## Decision

Keep the existing runtime, ownership lock and private IPC boundary. Use native
Session document families for permanent task/request/native identity lookup,
a four-slot active manifest, and fixed-size append-only catalog/event pages.
Migrate at most 64 legacy rows in one native commit; retain the old document as
sticky history and an immutable migration source. No SQL or Storage escape hatch.

Pi 1.2.0 exposes `Storage.scanDocuments` but not `Tx.scanDocuments`. Consequently
we use explicit numbered catalog pages and a bounded manifest, not a nonexistent
Harness document scan. History and native conversations accumulate; this is not
unlimited storage or a retention policy.

Charge physical model sends in the provider API's injected fetch, with attribution
from GenerationTask beforeRequest's Chord abort signal. This covers Pi AI internal
HTTP retries and native retries/recovery. Gate tools in their actual execute wrapper,
including safe replay recovery, which bypasses beforeTool. Disable deferred provider
operations and task compaction until equivalently metered; no new provider/runtime.
Persist deadline and counters at admission and charge before dispatch, burning a
reservation if a crash prevents the effect. No refunds or billing accuracy claim.

Pin `@js-temporal/polyfill` **0.5.1** in Engine, using host ICU IANA data. Skip DST
gaps, choose the earlier fold instant, reconcile only the latest due slot within
an inclusive 60 minutes, and persist a monotone processed watermark. Scheduling
is an Engine wake coordinator calling the existing Task admission, never a second
Agent scheduler, daemon or unbounded queue.

The frozen contract (deleted in WIVYN-75; see git history) defined public v7 DTOs, Engine-only
ports, exact owner confirmation/ceiling semantics, pagination, legacy protocol
behavior and A/B/C/D ownership. Read-only pending-proposal discovery and exact
proposal lookup survive lost Renderer payloads without writing, extending expiry
or activating plans. Routine-proposal and Action-approval Inbox targets have
separate discriminants. Task pages/admission mutations expose bounded summaries;
full instructions/answers are fetched only by task_detail/result_get. Worst-case
32-item UTF-8 JSON encoding is contract-tested without raising IPC limits.
v7 remains unregistered until D. No UI, timer,
resident behavior, migration or budget gate is enabled by Stage 0.

## Alternatives and consequences

Raising the registry limit preserves linear full-history dispatch work and cannot
support indefinite request deduplication safely. A new database or runtime violates
project invariants. Counting only Task creation, native generation IDs, or
beforeTool misses real retries/replay. Disabling all retries alone would not
cover restart sends; it is not the adopted proof.

The preflight uses the installed declarations and real SQLite, local synthetic
HTTP and native tasks. B still implements production validation, migration and
lifecycle; D still installs attribution/gates on every dispatch path before
recovery. A/C use synthetic ports until integration. Evidence and limits are
recorded here. Owner merges; agents do not.
