# GUI <-> Engine transport contract

Status: **proposed sketch**. Types do NOT exist in the repository yet. The initial implementation Issue must finalize and test them.

## Principles

- All commands have a client-generated `requestId` for retry safety.
- All events have a stable `eventId`, `conversationId`, timestamp, type, and serial `seq` within a conversation.
- A reconnect requests a canonical snapshot; deltas are best-effort display updates and must not be the only source of truth.
- Events visible to the GUI only after the durable action is committed, except explicitly marked ephemeral streaming updates.
- No provider tokens, raw secrets, or arbitrary file contents in telemetry by default.

## Candidate envelope

```ts
export type GuiEvent = {
  schemaVersion: 1;
  eventId: string;
  conversationId: string;
  seq: number;
  timestamp: string;
  durable: boolean;
  type: 'snapshot' | 'message.delta' | 'message.committed' |
        'tool.started' | 'tool.progress' | 'tool.finished' |
        'task.status' | 'approval.required' | 'error';
  payload: unknown; // validate and specialize in implementation
};
```

The `seq` field is a proposed app-level sequence; do not assume Pi Durable provides this number directly. If using ephemeral updates, specify how gaps and duplicate frames are handled.

## HTTP endpoints (examples, not promises)

```text
GET  /health
GET  /conversations
POST /conversations
GET  /conversations/:id/snapshot
POST /conversations/:id/messages    (requestId required)
GET  /conversations/:id/events      (SSE or upgrade to WS, pending ADR)
```

Every implementation PR changing public contracts must update this document, schema tests, and at least one frontend/back-end integration test.
