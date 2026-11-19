# @wivyn/protocol

The zod schemas every call, reply and event between the app and the core is checked against. TypeScript types derive from them; the native app's Swift types are generated from them by `src/swift.ts` (`pnpm swift`) ([ADR-0019](../../docs/DECISIONS/0019-native-core.md)). The package has no Pi, provider or database imports.

| Path | Holds |
| --- | --- |
| `src/wire/envelope.ts` | The call/reply/event envelope, byte limits, error codes |
| `src/wire/contract.ts` | `defineContract` for a module's methods and events, `createClient` for callers, `serve`/`implement` and `ModuleError` for the module that serves it |
| `src/modules/<name>.ts` | One file per core module with a protocol contract or shared schemas. Named as in `apps/core/src/modules/` |
| `src/modules/conversations/` | The largest module, split into `index.ts` (contract), `schemas.ts` (submission, snapshot, metadata, cancel) and `transcript.ts` |
| `src/swift.ts` | The Swift generator: zod → JSON Schema → `Codable` types in `apps/macos/WivynKit`. `swift.test.ts` fails when the committed file is stale |

From the repository root, `pnpm test` runs round-trip and rejection tests beside the files they cover. Development reads source through the `development` export condition; `pnpm build` emits `dist/`. Every method is described in [PROTOCOL](../../docs/PROTOCOL.md).

All four mind contracts have core handlers. Their shared view schemas are in `modules/mind.ts`; no continuous mood or relationship values cross the protocol. Exporting these contracts generates Swift types without installing runtime handlers.

`ModelSlotsSchema` includes `title` and `mind`: the latter selects the post-turn introspection model, with the same default-model fallback. Both generate optional model references for the native settings page.

The file-memory methods and file view types are removed. Graph methods are served with bounded node/edge/evidence pagination.

`rewind.apply` accepts optional `eraseMind` (default false); generated Swift carries the field. The core journals the choice and coordinates mind effects after restoring/forking. The native rewind sheet passes the switch (WIVYN-175).


WIVYN-170 adds independent edge/evidence cursors and next fields to memory.node, returns nodeId from versioned owner revision, and pages emotion.concerns. MindCursor allows 2,000 characters and concern text 4,000 to match current persisted content. Generated Swift carries these fields; no native UI is introduced.


WIVYN-171 pages self.portrait, pulse changeset operations/rejections and status events, separates presenceShown from presence reads, adds composedAt to presence replies/events and returns skipped reasons plus a continuation from revert. Visibility kinds include durable backoff/recovery and compaction/forgetting diagnostics. OpView supports composite row identifiers. Budget settings are persisted core state; exploration runs use the core queue and the native mind page.

WIVYN-177 removes the unused desktop contract and its generated Swift methods; folder panels and link opening use AppKit directly. `pulse.explorations` pages pulse-origin roots, and changesets include a core-owned kind (WIVYN-221).

`pins` serves read/set only; unused pin reordering and its input schema are removed (WIVYN-177). Existing stored pin identities and revisions are preserved.
