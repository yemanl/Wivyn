# Shared contracts

Accord holds the zod schemas that every boundary validates: Pergola ↔ preload ↔ Main ↔ Heartwood. TypeScript types derive from the schemas. The package has no Pi, provider or database imports.

`pnpm test` runs JSON round-trip and rejection tests. `pnpm --filter @wivyn/accord build` emits JavaScript and declarations into ignored `dist/`. Development reads source through the `development` export condition; compiled consumers use `dist/`.

## Modules

| Module | Contract |
| --- | --- |
| `index.ts` | Health, submission, admission, conversation metadata and list, the v1/v2 worker envelopes (`DesktopRequestSchema`/`DesktopReplySchema`), the pending journal and the `DesktopBridge` preload surface |
| `transcript.ts` | Transcript v2 snapshots: the turn ledger plus paged items (messages, reasoning, tools with a Heartwood-chosen content type, ask, changes, errors) |
| `activity.ts`, `capabilities.ts` | v5 live activity: attach/poll/detach envelopes and bounded projections; tool names are any well-formed identifier |
| `conversation-pins.ts` | v8 pins: read, desired-state set and revision-bound reorder, capped at 4,096 bytes |
| `turn-cancel.ts` | v15 turn cancel |
| `ask.ts` | v16 ask answers |
| `settings.ts` | v17 settings: write-only model keys, key-free model status, file Skill metadata and Vine status |
| `composer.ts` | v18 composer model and context usage |
| `model-probe.ts` | v19 model discovery and connection tests |
| `open-link.ts` | Links handed to Main |

Every private envelope carries a correlation UUID. Each `validate*Reply` binds the reply to its request's id and expected kind, so a stray or mismatched reply is rejected rather than trusted. See [contracts](../../docs/CONTRACTS.md).
