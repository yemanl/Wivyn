# Architecture

Status: Pi Durable / SQLite Engine merged via [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4). The existing React/Vite GUI remains a development diagnostic. **Desktop GPUI remains a preferred candidate under feasibility validation; first PoC PR #10 reported No-Go for native text/accessibility/scrolling gates.** The follow-up is [SPIKE-002 #11](https://github.com/Yeman-sker/Wivyn/issues/11), not a full product rewrite. See [ADR-0006](DECISIONS/0006-native-desktop-gpui.md) and [DESKTOP](DESKTOP.md).

## Current implementation

`apps/web` validates health through `packages/contracts`; it remains a connection diagnostic. Node HTTP in `apps/engine/src/server.ts` validates Host, Origin, JSON size, and submissions. `agent.ts` alone owns the actual Harness and SQLite. Its versioned app document stores the stable UUID and ordered immutable request reservations. It reconciles admission before resuming configured work. Snapshot translation reads native committed answers and exposes app schemas, never raw runtime records. `provider.ts` owns explicit model configuration and credentials. No tools or extensions are enabled.

An exclusive engine directory lock protects the single-writer invariant; stale locks require manual recovery. Shutdown aborts unfinished generation, awaits Harness close, then releases ownership. Missing configuration leaves pending work paused. See [run and recovery instructions](../README.md).

The GUI imports no engine code. Development resolves shared schemas using the development condition. Builds emit contracts before engine and web assets. The root supervisor loads .env only into the engine child and stops both services on signal or startup failure.

## Candidate native Desktop process topology (product adoption not approved)

```text
Wivyn Desktop (Rust + GPUI, native window)
   | app-owned, versioned, bounded local IPC (PoC: child stdio)
   v
Wivyn Agent Engine (Node.js + strict TypeScript)
   | Pi Durable + Pi AI + approved extensions/tools
   v
SQLite (single process ownership; durable tasks and transcripts)
```

The desktop process supervises a child Engine process. GPUI does not import or reimplement Pi Durable. The first spike validates a **child stdio IPC** as a private one-to-one local transport; no background daemon or unauthenticated localhost listener is required for the packaged target. Production IPC and packaging remain conditional on PoC evidence. The existing HTTP endpoints remain dev/test adapters until migration is proven. [Performance gates](PERFORMANCE.md) and [desktop policy](DESKTOP.md) govern verification.

## Superseded browser-centric sketch (historical, not the desktop target)

This historical diagram includes planned boundaries; its browser-GUI line is **superseded by the GPUI-native target above**. Do not implement a browser product from it. Approvals, tools, memory, and delta delivery are not implemented in the current slice described above.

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

Phase 1: native desktop window and reliable chat; then read-only tools. Phase 2: explicit memory and restricted coding tools. Phase 3: specialist agent delegation via a separate adapter, possibly Pi Coding Agent. Add only after real need and tests.

## Open questions (decision required before implementation)

- HTTP streaming (SSE) versus WebSocket; choose one after the vertical slice prototype.
- Approval UX and interruption semantics.
- Pagination and a cursor design before adding incremental transport.
