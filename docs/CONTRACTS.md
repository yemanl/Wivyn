# GUI and engine transport contract

Status: implemented in the Issue #3 branch, pending owner review. [Schemas](../packages/contracts/src/index.ts) are authoritative. Every typed payload is strict and has `schemaVersion: 1`; unknown fields and unsupported versions are rejected.

## HTTP API

The engine binds to `127.0.0.1:4318`. Browser Origin must be exactly `http://127.0.0.1:5173`; Host must be the exact loopback host and port. No-Origin local clients are allowed. Responses are JSON with `Cache-Control: no-store`. These controls are not local-client authentication. The adapter refuses startup when a Workspace setting is present or the database has a durable Workspace binding, even after grant revocation. No endpoint is exposed in that case; use private Electron IPC. The endpoint contract below applies only to never-granted no-workspace diagnostic databases. See [security](SECURITY.md).

| Endpoint | Result |
| --- | --- |
| `GET /health` | 200: service `wivyn-engine`, status `ok`, runtime `pi-durable`, agent `ready`, `not_configured`, `misconfigured`, or `unavailable` |
| `GET /conversation` | 200: stable app UUID `conversationId`, ordered `requests`, ephemeral `progress` |
| `POST /messages` | 202 after durable admission: `conversationId`, `requestId`, `durable: true` |
| `OPTIONS /messages` | 204: allow POST and Content-Type for exact GUI Origin |
| Other paths or methods | 404 |

A submission contains UUID `requestId`, UUID `conversationId`, and `message` of 1–4,000 characters after trimming. JSON bodies are limited to 16,384 bytes. Only the single persisted root conversation is supported; unknown UUIDs return 404. A request ID is scoped to that root: identical normalized payload retries return the same admission without another turn, including after restart; changed message returns 409. The engine first reserves input in an app-owned durable document, then submits it to Pi Durable. If a crash occurs between these steps, startup submits the reservation. A reservation can therefore appear pending even if the caller never received 202; retry the same ID after an ambiguous response.

Each snapshot request contains `requestId`, normalized `message`, `durable: true`, and `outcome`: `{status: "pending"}`, `{status: "answered", answer: string}`, or `{status: "failed", code: "provider_failed"}`. Only committed assistant text is returned. Thinking, tool internals, partial generation, provider errors, and runtime IDs are excluded. Terminal failure requires a new request ID to try again. The array preserves admission order and contains one entry per request ID.

`progress` contains `durable: false`, ISO UTC `observedAt`, `agent` readiness, and `state`: `idle`, `working`, `awaiting_configuration`, or `unavailable`. This is an observation, not a durable event. It may change without a new committed answer. Health indicates the HTTP service is available; `agent` separately determines whether it can admit work. Keyless/misconfigured engines keep history readable and do not schedule pending work.

## Reconnection and failures

Poll the full snapshot to reconnect. There is no stream, event ID, sequence counter, replay cursor, or delta merge. Never infer completion from 202 or transient progress. An unfinished model call may restart; committed answers are not regenerated. HTTP responses can be lost after commit, so reuse request IDs rather than generating a new one for a transport retry.

Boundary errors use `{ "error": "code" }`: 400 `invalid_json`/`invalid_submission`/`request_failed`, 403 `untrusted_host`/`untrusted_origin`, 413 `body_too_large`, 415 `json_required`, 404 `unknown_conversation`/`not_found`, 409 `request_id_conflict`, and 503 `agent_not_configured`/`runtime_unavailable`. Unexpected snapshot/runtime errors return a fixed 503 rather than provider details. These errors are ephemeral and carry no persistence promise.

The browser diagnostic validates health before displaying connected, polls three seconds after the preceding check settles, and times out after two seconds. Check connection aborts and retries. Conversation polling is currently an API capability; the GUI chat flow is deferred.

## Private Electron transport (Issue #13 branch)

Main mediates sandboxed preload `getHealth`, `getConversation`, and `submitMessage`; renderer never connects to HTTP. The same v1 health/admission/submission/snapshot schemas cross an isolated utility-process message port. Requests/replies carry correlation UUIDs, strict allowlisted operations and fixed public errors; `close` is main-only. Main verifies owning webContents, top frame and exact app-local URL; no arbitrary channels or runtime objects cross the bridge.

`getConversation` returns `{ snapshot, pending }` where pending is null or the original v1 submission persisted by main before transmission. Clear it only when the same conversation/request ID/message appears in the durable snapshot. On relaunch/reconnection, reconcile before retry: if absent, restore the immutable draft and retry its existing UUID/payload. Different payloads cannot replace unresolved admission. ACK remains admission only; assistant text comes from committed snapshot outcomes. Production has no lost-ACK endpoint.
