# ADR-0013: Conversation turn cancellation

Status: accepted, 2026-10-23 (owner decision on [WIVYN-17](https://linear.app/yeman/issue/WIVYN-17/composer-stop-cancel-a-conversation-turn)).

## Context

The composer could only show a busy state while the model generated an answer. Pi Durable already had the primitives — durable abort marks, `Conversation.abort`, an abort protocol on the generation task that settles inputs `unanswered`/`aborted` and commits any partial text — but nothing exposed them for chat turns. The owner confirmed two semantics: stop covers the conversation's whole outstanding generation (live turn plus queued inputs), and a cancelled turn keeps the partial text it had already generated.

## Decision

- The Engine exposes `cancelTurn({conversationId, requestId})` over private desktop IPC only (v15 `turn_cancel`). The HTTP diagnostic stays submit-only; there is no HTTP cancel and no cancel journal in Main — a lost cancel leaves the turn running and can simply be repeated.
- Stop is conversation-scoped: `Conversation.abort` withdraws queued inputs and aborts the live non-background task, resolving only when the scope is idle. This matches what the runtime can actually abort; a batched run cannot be cut per request.
- Cancelling never retracts saved messages. The aborted settlement surfaces as a new snapshot outcome `{status: "cancelled", partial}`; the reply itself carries status only, so partial text and answers travel through the snapshot alone.
- The cancel is idempotent by request ID: settled requests return their terminal status without native work; unknown conversation/request are `unknown_conversation`/`unknown_request`.
- The request runs outside the legacy serial queue (abort can wait for idle and must never stall chat admission) and behind the same trusted-sender, schema and byte-gate validation as every other private operation.
- The renderer swaps the composer send button to stop via a crossfade keyed off one shared transcript watcher (snapshot pending, live activity, or an unobserved admitted send); a lost cancel reply is re-checked by the same request ID against the snapshot, mirroring the send-retry rule.

## Consequences

Task-owned reference requests sit outside the ordinary ownership scope: cancelling one reports a still-pending outcome and the renderer keeps verifying, which is acceptable because the composer only ever cancels its own chat requests. The partial text is located by transcript position (assistant entries with `stopReason: "aborted"` after the request's user entry) because the runtime discards the committed entry's ID; a runtime that someday returns a direct pointer can replace the scan without contract changes.
