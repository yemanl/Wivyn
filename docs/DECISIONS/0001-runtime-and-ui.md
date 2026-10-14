# ADR-0001: Runtime and UI

Status: accepted as initial direction; implementation pending.

## Context
Wivyn needs a fast GUI and a general-purpose durable personal agent.

## Decision
Use a TypeScript monorepo, React + Vite browser GUI, Node.js engine with Pi Durable behind an adapter, and SQLite owned by the engine. Evaluate Tauri after the working vertical slice.

## Consequences
Frontend and engine evolve independently. Pi Durable experimental APIs must be pinned and tested. See [architecture](../ARCHITECTURE.md).
