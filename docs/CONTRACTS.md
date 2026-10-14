# GUI and engine transport contract

Status: **skeleton implemented on the Issue #1 branch**. [Schemas](../packages/contracts/src/index.ts) are authoritative. Future conversation and streaming contracts remain proposed.

## HTTP skeleton

The engine binds to `127.0.0.1:4318`. The GUI origin is exactly `http://127.0.0.1:5173`. See [security](SECURITY.md) for origin and Host checks.

| Endpoint | Result |
| --- | --- |
| `GET /health` | HTTP 200 JSON with `schemaVersion: 1`, `service: "wivyn-engine"`, `status: "ok"`, `runtime: "not-implemented"` |
| `POST /messages` | Validate submission, then HTTP 501 with an ephemeral error event |
| `OPTIONS /messages` | HTTP 204, allow POST and Content-Type for the exact GUI origin |
| Other paths or methods | HTTP 404 |

A submission contains `schemaVersion: 1`, UUID `requestId`, UUID `conversationId`, and a message of 1 to 4,000 characters after trimming. Unknown fields are rejected. The JSON request body limit is 16,384 bytes. The stub performs no side effect and admits no task.

The error event contains `schemaVersion: 1`, a generated UUID `eventId`, the submission's `requestId` and `conversationId`, `seq: 0`, an ISO UTC `timestamp`, `durable: false`, and `type: "error"`. Its payload is exactly `code: "runtime_unavailable"`, `message: "The agent runtime is not implemented."`, and `retryable: false`.

`seq: 0` denotes an isolated stub rejection. It is not a durable conversation counter. Repeating a request produces another rejection with a fresh event ID; request IDs carry correlation only, with no deduplication guarantee. There are no streamed frames, snapshot endpoints, or durable events.

Boundary errors use `{ "error": "..." }` with HTTP 400 for invalid JSON/submission, 403 for untrusted Host/Origin, 413 for excess body size, and 415 for a non-JSON Content-Type. Unexpected or aborted request parsing fails closed with 400 when a response is possible. These HTTP errors are separate from the typed runtime rejection.

## Connection behavior

The GUI validates health before displaying connected. A failed request, invalid health schema, HTTP error, or two-second timeout displays disconnected. Polls run three seconds after the preceding request settles and never overlap. Check connection aborts the current check and starts a new one. Reconnection checks current health; it does not recover conversations.

## Deferred transport requirements

Before durable integration, finalize app-level snapshot/delta schemas, stable event IDs, monotonic per-conversation ordering, request admission idempotency, and replay behavior. Durable events must follow committed actions. Mark ephemeral updates explicitly and specify handling for gaps and duplicate frames. Choose SSE or WebSocket only with the real runtime vertical slice. Do not expose raw runtime objects or provider secrets.
