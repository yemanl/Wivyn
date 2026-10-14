# Architecture

Status: **connection skeleton implemented; agent architecture proposed**. See [ADR-0001](DECISIONS/0001-runtime-and-ui.md) and the proposed [ADR-0004](DECISIONS/0004-skeleton-http.md).

## Implemented skeleton

`apps/web` validates HTTP health from `apps/engine` through `packages/contracts`. The engine uses Node HTTP with loopback Host/Origin checks and a bounded JSON submission rejection. It has no Pi adapter, storage, tools, or model access. `scripts/dev.mjs` starts Vite through its Node API and supervises the engine child. It stops both on signals or engine exit. See [contracts](CONTRACTS.md) and [run instructions](../README.md).

The GUI imports no engine code. Development resolves shared schema source with the `development` package condition. Builds emit contracts first, then engine JavaScript and web assets. The rest of this document describes the future agent design.

## Bounded architecture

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

## Pi Durable facts to validate against pinned version

The upstream README for `@earendil-works/pi-durable` 1.2.0 calls the library **experimental**. It documents `Harness.open()`, `harness.root()`, `submit()`, `wait()`, `harness.resume()`, `requestId` for duplicate admission, named extensions, and `openNodeSqliteStorage()` from `@earendil-works/pi-durable/storage/sqlite/node`. The harness records commits; tool replays depend on the tool's declared replay safety. Reusing an externally side-effecting tool is NOT guaranteed exactly-once.

The implementation agent MUST verify exact signatures and event shape against the pinned installed version; this document is not an API transcription.

## Transport

- App-level commands: create/list/open conversation, submit message, approval response, task status, cancel where supported.
- Stream app-level events from the engine; preserve `requestId`, conversation identity, event IDs, and monotonic ordering.
- Reconnection starts from a current snapshot and resumes deltas; never assume the client received all live events.
- Do not send raw internal runtime objects to the browser; translate into [shared contracts](CONTRACTS.md).

## Durable execution

- Use SQLite under one engine writer process.
- On reopen, reconcile pending tasks with Pi Durable's supported resume mechanism.
- `MemoryStorage` is for tests only; it does not persist across restarts.
- Distinguish model generation, read-only replay-safe tools, and side-effecting tools.
- Agent memory is an application feature, not a synonym for durable transcript persistence.

## GUI performance

- Independent render subscriptions for current conversation, activity, and diagnostics.
- Stream text in bounded batches; avoid re-rendering the entire transcript on each token.
- For long conversations virtualize the list and preserve stable row IDs.
- Measure local render latency separately from upstream model token time.

## Extension path

Phase 1: core chat and read-only tools. Phase 2: explicit memory and restricted coding tools. Phase 3: specialist agent delegation via a separate adapter, possibly Pi Coding Agent. Add only after real need and tests.

## Open questions (decision required before implementation)

- Exact Pi Durable and Chord patch versions, model provider configuration, and provider authentication path.
- HTTP streaming (SSE) versus WebSocket; choose one after the vertical slice prototype.
- Approval UX and interruption semantics.
- How app-level snapshots map to the pinned Pi Durable event stream.
