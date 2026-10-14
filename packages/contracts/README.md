# Shared contracts

Strict Zod runtime schemas define health, submission, durable admission, request outcome, and conversation snapshots with explicitly ephemeral progress. TypeScript types derive from those schemas. This package contains no Pi, provider, or database implementation. See [protocol](../../docs/CONTRACTS.md) for fields, retry semantics, limits, and reconnection.

`pnpm test` runs JSON roundtrip and rejection tests. `pnpm --filter @wivyn/contracts build` emits JavaScript and declarations into ignored `dist/`. Development uses the `development` export condition to read source; compiled consumers use `dist/` after a root build.

Electron uses `DesktopRequestSchema`/`DesktopReplySchema` over the private worker port with a version, correlation UUID, and allowlisted operation. `DesktopBridge` is the narrow preload surface. `DesktopConversationSchema` pairs a durable snapshot with the one retained ambiguous submission, without exposing Pi internals. HTTP DTOs and behavior remain unchanged.
