# ADR-0001: Runtime and UI

> **Amended** Runtime retained. UI replaced by [ADR-0019](0019-native-core.md).

Status: **historical initial decision**. Its browser/Vite product direction and Tauri follow-up are **superseded by [ADR-0006](0006-electron-desktop-e2e.md)**. The Node.js/TypeScript + Pi Durable + SQLite Engine decision remains.

## Context
Wivyn needs a fast GUI and a general-purpose durable personal agent.

## Decision
Use a TypeScript monorepo, React + Vite browser GUI, Node.js engine with Pi Durable behind an adapter, and SQLite owned by the engine. Evaluate Tauri after the working vertical slice.

## Consequences
Frontend and engine evolve independently. Pi Durable experimental APIs must be pinned and tested. See [architecture](../ARCHITECTURE.md).
