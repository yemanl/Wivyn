# Architecture

Status: durable engine merged in main; native desktop is an Issue #9 technical PoC pending owner review. See [ADR-0001](DECISIONS/0001-runtime-and-ui.md) and proposed [ADR-0005](DECISIONS/0005-durable-snapshot-api.md).

## Current implementation

`apps/web` validates health through `packages/contracts`; it remains a connection diagnostic. Node HTTP in `apps/engine/src/server.ts` validates Host, Origin, JSON size, and submissions. `agent.ts` alone owns the actual Harness and SQLite. Its versioned app document stores the stable UUID and ordered immutable request reservations. It reconciles admission before resuming configured work. Snapshot translation reads native committed answers and exposes app schemas, never raw runtime records. `provider.ts` owns explicit model configuration and credentials. No tools or extensions are enabled.

An exclusive engine directory lock protects the single-writer invariant; stale locks require manual recovery. Shutdown aborts unfinished generation, awaits Harness close, then releases ownership. Missing configuration leaves pending work paused. See [run and recovery instructions](../README.md).

The GUI imports no engine code. Development resolves shared schemas using the development condition. Builds emit contracts before engine and web assets. The root supervisor loads .env only into the engine child and stops both services on signal or startup failure.

## Native desktop technical PoC

The owner-approved [Issue #9](https://github.com/Yeman-sker/Wivyn/issues/9) selects Rust/GPUI, Node/TypeScript/Pi Durable and engine-owned SQLite. [Architecture PR #8](https://github.com/Yeman-sker/Wivyn/pull/8) remains a separate documentation review; this spike does not merge its drafts. The existing HTTP diagnostic remains available.

```text
Native Rust/GPUI host (apps/desktop)
    | spawn trusted explicit Node path; private versioned JSON-lines pipes
    v
Desktop IPC adapter (apps/engine/src/desktop.ts)
    | handshake / health / snapshot / submit / shutdown
    v
Existing openAgent() / Pi Durable Harness / engine-owned SQLite

React diagnostic -> existing loopback HTTP adapter -> same openAgent() boundary
```

Each adapter runs in its own Engine process; the ownership lock prevents two adapters opening the same data directory. Rust owns process supervision and app DTOs only. It receives neither provider configuration nor raw durable runtime records. Only Node reads an explicitly supplied engine environment file. No shell interpolation, reflected RPC, public IPC port or new Agent Runtime is introduced.

[Desktop contracts](../packages/contracts/README.md) cap JSON payloads at 1 MiB excluding the delimiter, validate both directions and bound pending work. Rust reserves capacity for shutdown, enforces operation and partial-frame deadlines, then kills and reaps its owned child if graceful close exceeds the bound. A child crash is shown as disconnected; a stale ownership lock is retained for safe manual recovery. Restart happens off the UI thread and reopens the same temporary conversation.

The native multiline editor implements the GPUI platform input handler, UTF-16 offsets and marked composition. Enter adds a line outside composition; only the explicit Submit action admits a turn. Text clears only after matching durable admission and only if it has not since changed. This implementation is a validation editor with accessibility and layout limitations, documented in the [desktop README](../apps/desktop/README.md). The virtualized stress list is synthetic and local, not 10k SQLite records fetched over IPC.

## Earlier proposed browser target

This diagram includes planned boundaries. Approvals, tools, memory, and delta delivery are not implemented in the current slice described above.

```text
Local browser GUI (React / Vite)
    | validated commands + typed events
    v
Engine API (Node.js, bound to loopback)
    |-- Auth / origin check / policy and approvals
    |-- GUI event adapter: snapshots, deltas, reconnect
    |-- Memory plugin (explicit and editable)
    |-- Coding tools in restricted working directory
    |-- Pi Durable adapter (isolate experimental API)
           |-- Pi Durable Harness + registry + tasks
           |-- Pi AI model access
           +-- SQLite storage (engine is sole writer)
```

Separate layers prevent GUI rerenders or transport reconnections from changing agent execution semantics. The GUI must never read/write SQLite directly.

## Pinned runtime validation

The upstream README for `@earendil-works/pi-durable` 1.2.0 calls the library **experimental**. It documents `Harness.open()`, `harness.root()`, `submit()`, `wait()`, `harness.resume()`, `requestId` for duplicate admission, named extensions, and `openNodeSqliteStorage()` from `@earendil-works/pi-durable/storage/sqlite/node`. The harness records commits; tool replays depend on the tool's declared replay safety. Reusing an externally side-effecting tool is NOT guaranteed exactly-once.

Issue #3 validates installed 1.2.0 declarations and source for Harness.open, root/configure, versioned documents, submit request IDs, read-only viewState, close, resume, and Node SQLite storage. Offline tests exercise actual settlement and reopening. This document is not an API transcription.

## Current transport and recovery

[Contracts](CONTRACTS.md) defines strict HTTP admission and full snapshot polling. Reconnection reads current committed state; ephemeral progress is explicitly marked. There is no stream or replay cursor. An incomplete provider call may be repeated, but native request IDs and the app ledger prevent duplicate committed turns. Durable transcript storage is not long-term preference memory.

## GUI performance

- Independent render subscriptions for current conversation, activity, and diagnostics.
- Stream text in bounded batches; avoid re-rendering the entire transcript on each token.
- For long conversations virtualize the list and preserve stable row IDs.
- Measure local render latency separately from upstream model token time.

## Extension path

Phase 1: core chat and read-only tools. Phase 2: explicit memory and restricted coding tools. Phase 3: specialist agent delegation via a separate adapter, possibly Pi Coding Agent. Add only after real need and tests.

## Open questions (decision required before implementation)

- HTTP streaming (SSE) versus WebSocket; choose one after the vertical slice prototype.
- Approval UX and interruption semantics.
- Pagination and a cursor design before adding incremental transport.
