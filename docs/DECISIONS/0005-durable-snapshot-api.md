# ADR-0005: Durable admission and snapshot polling

> **Amended.** Durable admission and snapshots stand. HTTP polling gave way to the stdio protocol ([ADR-0019](0019-native-core.md)), the single OpenAI-compatible model to four provider protocols, and the stale-lock fail-closed rule to process-identity lock recovery ([SECURITY](../SECURITY.md#channels-and-data-directories)).

Status: accepted with owner-reviewed and merged PR #4, 2026-10-14. Supersedes ADR-0004's message rejection stub; the loopback HTTP path remains a development adapter pending secure Electron IPC.

## Context

Issue #3 requires actual model execution and recoverable SQLite state while keeping the GUI independent of experimental Pi APIs. Native live watch callbacks do not replay missed frames. Native request deduplication checks request type, so the app must enforce immutable message payloads itself. Upstream SQLite storage provides no process ownership lock.

## Decision

Use pinned Pi Durable, Pi AI, and Chord 1.2.0 in an engine-only adapter. Persist one app UUID and ordered request reservations in a versioned conversation document. Compare reused request IDs before native submission. Reconcile reservations on configured startup; resume incomplete generation using Harness scheduling. Expose committed input and answer snapshots plus explicitly ephemeral progress through strict app schemas.

Choose full snapshot HTTP polling for this slice. SSE and WebSocket would require replay/gap/cursor rules that the current GUI does not need. Raw Pi state stays inside the engine. A single explicit OpenAI-compatible chat-completions provider supports the user-managed gateway and arbitrary model ID; no credential catalog or ambient key fallback is used. Plain HTTP is limited to 127.0.0.1; other destinations require HTTPS.

Preserve exact loopback Host/Origin checks, JSON limits, and no-Origin local CLI access. Treat local clients as trusted: there is no authentication. An exclusive directory lock prevents concurrent SQLite owners. Stale locks fail closed and require manual verification. Graceful shutdown closes Harness before releasing ownership.

## Consequences

202 acknowledges durable input rather than model completion. A request may exist despite a lost response; payload-stable retries converge. Pending model calls can be repeated after interruption, so external requests are not exactly-once. Committed answers survive restart. SQLite WAL synchronous NORMAL does not guarantee power-failure survival. Polling transfers the full transcript and is intended for this bounded slice; pagination, streaming, authentication, multiple conversations, tools, and approvals need later design.

Enabling the provider authorizes sending conversation context to its configured endpoint. Credentials remain engine-only. Public snapshots and routine logs exclude raw provider errors; private SQLite may retain internal runtime failure records. Keyless startup reads history without settling pending work against a missing model. Adapter errors fail closed with fixed public messages.
