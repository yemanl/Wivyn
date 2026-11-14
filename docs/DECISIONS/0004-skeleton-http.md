# ADR-0004: Bounded HTTP for the connection skeleton

> **Superseded.** Wivyn has no HTTP boundary: the core talks to the app over stdio ([ADR-0019](0019-native-core.md)).

Status: accepted for P0-001 with PR #2; message rejection stub superseded by accepted ADR-0005. Reviewed 2026-10-14.

## Context

Issue #1 needs real GUI connectivity and a validated transport stub without admitting agent work. ADR-0001 already selects React, Vite, and Node. A streaming protocol cannot be validated against a runtime that this Issue deliberately excludes.

## Decision

Use direct browser HTTP requests to the loopback engine for health polling. Validate JSON through the shared schema package. Return an ephemeral HTTP 501 error for valid submissions. Use Node HTTP and the Vite Node API, with no additional server framework or process manager. A root supervisor owns the frontend and terminates the engine child on signal or failure.

## Alternatives

A Vite proxy gives a same-origin development URL but adds development-specific routing that a built frontend would need to reproduce. Direct HTTP tests the actual GUI-engine boundary in development and preview, with an explicit Origin allowlist. SSE and WebSocket are deferred until the runtime vertical slice can establish event and recovery behavior.

## Consequences

Local ports and the allowed GUI origin are fixed. The GUI shows real engine availability independently of the Vite server. This skeleton promises no durable ordering or deduplication. Engine and contract edits require restarting the root dev command. Origin checks protect against foreign web pages; they do not authenticate other local processes. Future remote access requires its own design.

Issue #3 proposes replacing the message rejection stub with [ADR-0005](0005-durable-snapshot-api.md). Health and local HTTP boundary choices remain applicable.
