# Architecture

Status: **Pi Durable + SQLite Engine merged in [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4)**. This Issue #13 branch implements the first Electron Desktop and real Playwright window E2E slice. Installer/release packaging remains deferred. See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [DESKTOP](DESKTOP.md) and [E2E](E2E.md).

## Current implementation

`apps/web` validates health through `packages/contracts`; it remains a connection diagnostic. Node HTTP in `apps/engine/src/server.ts` validates Host, Origin, JSON size, and submissions. `agent.ts` alone owns the actual Harness and SQLite. Its versioned app document stores the stable UUID and ordered immutable request reservations. It reconciles admission before resuming configured work. Snapshot translation reads native committed answers and exposes app schemas, never raw runtime records. `provider.ts` owns explicit model configuration and credentials. Issue #19 adds an opt-in read-only workspace extension; without a grant the registry contains no file tools.

An exclusive engine directory lock protects the single-writer invariant; stale locks require manual recovery. Shutdown aborts unfinished generation, awaits Harness close, then releases ownership. Missing configuration leaves pending work paused. See [run and recovery instructions](../README.md).

The GUI imports no engine code. Development resolves shared schemas using the development condition. Builds emit contracts before engine and web assets. The root supervisor loads .env only into the engine child and stops both services on signal or startup failure.

## Electron Desktop implementation

```text
Real desktop app (Electron)
  |- Main: lifecycle, permission checks, strict IPC validation
  |- Renderer: React + TypeScript, sandboxed, local assets only
  |     |- Preload: contextBridge allowlisted, app-owned operations only
  |- Supervised Agent worker (prefer tested utilityProcess)
       |- Node.js + TypeScript + Pi Durable / Pi AI
       |- Engine-owned SQLite and provider configuration

Playwright E2E --> launches actual Electron window, drives React controls
           --> validates committed Pi Durable/SQLite outcomes & restart
```

Electron 44.7.2's `utilityProcess.fork` runs the built Engine ESM with embedded Node 24.21.0. Real-window E2E exercises Pi Durable 1.2.0 and node:sqlite, including interrupted generation and full app restart. Development uses the same build and process paths; installer packaging is untested. No renderer direct SQLite, `ipcRenderer`, Node API, provider keys, shell, or generic IPC. Existing HTTP dev tests remain until Desktop IPC replacement is proved. See [DESKTOP](DESKTOP.md) and [SECURITY](SECURITY.md).

## Historical browser-centric planning sketch (superseded for product UI)

The following browser target is retained for historical context only; it is **not** the Desktop product architecture. Write tools, approvals, memory, and delta delivery are not implemented.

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

- Streaming delivery across secure Electron IPC requires a dedicated protocol; the initial slice uses full snapshots.
- Approval UX and interruption semantics.
- Pagination and a cursor design before adding incremental transport.

Main serves only bundled allowlisted assets from `wivyn://app`, validates sender/frame/URL and strict DTOs, and forwards requests over the supervised worker port. Snapshot and submission journal mutations serialize in main; `desktop-pending.json` retains one normalized payload/UUID across ambiguous delivery and restart. Main clears it only after matching durable admission. This sidecar is not SQLite and does not alter the Engine schema. Renderer polls sequentially, shows only committed answers, and restores/retries the retained payload when absent from history. See [private contracts](CONTRACTS.md) and [E2E evidence](evidence/issue-13/README.md).

## P0-004 tool execution and recovery

`workspace-tools.ts` constructs three typed `defineTool` registrations from the current trusted startup grant. `agent.ts` installs the named `wivyn.workspace` extension in `createRegistry`, opens the real Harness, binds the grant identity in a versioned conversation document, and configures the root's exact tools/extensions before resuming admissions. No substitute tool-call loop or upstream storage migration exists. GUI DTOs remain v1; snapshots still expose only committed final text and safe status. The renderer cannot grant access, inspect SQLite or call tools directly.

Installed Pi Durable 1.2.0 `ToolTask` version 2 records a validated `execute` checkpoint and replay policy before calling `execute(args, api, context)`. Results settle into `ToolResultEntry` transcript records with task receipts. Our read tools return bounded JSON text or safe `isError` results; cancellation follows Chord's `context.abortSignal`. They do not use the runtime environment or nested `executeTool`. Tool availability is enforced by the registry, including fabricated model calls.

Recovery of an uncommitted read requires both stored and current `replay: "safe"`; it rechecks current filesystem policy and may see changed source content. With no current implementation the native task settles an `interrupted` result. Committed results are reused while an interrupted subsequent generation is retried. An already prepared generation preserves its historical context/tool schemas; removing a grant does not erase prior content or rewrite this checkpoint. The current registry still refuses new execution. A workspace identity change is rejected to avoid retargeting pending calls. Native requestId admission plus the unchanged app payload ledger continue to prevent duplicate user turns; file reads and provider requests are not exactly-once or a filesystem snapshot.

See [actual API and test evidence](evidence/issue-19/README.md) and [supported filesystem trust boundary](SECURITY.md). Future side-effecting tools require approval and durable external-effect semantics before registry expansion.

## HTTP capability restriction after PR #20 review

HTTP startup calls `openAgent` with an internal `transport: "http"` restriction. A present Workspace setting rejects before opening storage; a persisted grant identity rejects before configuring/resuming any pending task. The existing startup catch closes Harness/SQLite and releases ownership. The Agent reports an Engine-only `requiresPrivateTransport` flag derived from current or prior grant; `startEngine` requires it to be explicitly false, and closes/rejects supplied private Agents before creating the server. Electron's default private Engine entry remains unchanged. This flag is not a renderer DTO or caller-supplied permission. No authentication framework or additional process is introduced. Historical file-derived data remains IPC-only after grant revocation; never-granted HTTP diagnostics retain the old behavior.
