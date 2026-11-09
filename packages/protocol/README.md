# Shared contracts

The protocol holds the zod schemas that every boundary validates: the app ↔ preload ↔ Main ↔ the core. TypeScript types derive from the schemas. The package has no Pi, provider or database imports.

`pnpm test` runs JSON round-trip and rejection tests. `pnpm --filter @wivyn/protocol build` emits JavaScript and declarations into ignored `dist/`. Development reads source through the `development` export condition; compiled consumers use `dist/`.

## The channel

| Module | Contract |
| --- | --- |
| `wire.ts` | The one call/reply/event envelope, the worker messages, byte limits and the `WivynBridge` preload surface |
| `contract.ts` | `defineContract` for a module's methods and events, `createClient` for callers, `implement` and `ModuleError` for the module that serves it |
| `modules/<name>.ts` | One contract per built-in module: `conversations`, `models`, `pins`, `activity`, `ask`, `skills`, `mcp`, `trellis` and `desktop` |

## Value schemas

| Module | Contract |
| --- | --- |
| `conversation.ts` | Agent readiness, submission, admission, conversation metadata, list and updates, the snapshot |
| `transcript.ts` | Transcript v2: the turn ledger plus paged items (messages, reasoning, tools with a core-chosen content type, ask, changes, errors) |
| `activity.ts` | Live activity events and bounded projections; tool names are any well-formed identifier |
| `conversation-pins.ts` | Pins: desired-state set and revision-bound reorder |
| `turn-cancel.ts` | Turn cancel outcomes |
| `ask.ts` | Ask items and answers |
| `settings.ts` | Write-only model keys, key-free model status, file Skill metadata and module status |
| `composer.ts` | Composer model choice and context usage |
| `model-probe.ts` | Model discovery and connection test input and failure codes |
| `open-link.ts` | Reading link targets, shared by the renderer and Main |

See [contracts](../../docs/CONTRACTS.md).
