# Shared contracts

Strict Zod runtime schemas define health, submission, durable admission, request outcome, and conversation snapshots with explicitly ephemeral progress. TypeScript types derive from those schemas. This package contains no Pi, provider, or database implementation. See [protocol](../../docs/CONTRACTS.md) for fields, retry semantics, limits, and reconnection.

`pnpm test` runs JSON roundtrip and rejection tests. `pnpm --filter @wivyn/contracts build` emits JavaScript and declarations into ignored `dist/`. Development uses the `development` export condition to read source; compiled consumers use `dist/` after a root build.

Electron uses `DesktopRequestSchema`/`DesktopReplySchema` over the private worker port with a version, correlation UUID, and allowlisted operation. `DesktopBridge` is the narrow preload surface. `DesktopConversationSchema` pairs a durable snapshot with that conversation's retained ambiguous submission, without exposing Pi internals. HTTP DTOs and behavior remain unchanged.

Issue #21 adds strict private v2 list/create/update/scoped-snapshot envelopes without changing v1 HTTP data shapes. Session metadata exposes public UUID/title/times/archive only; native IDs stay Engine-private. The main-only bridge list adds a nullable persisted selection UUID, and selection has its own validated main operation. `PendingJournalSchema` validates version-2 per-conversation unresolved inputs; a legacy single-v1 journal is still accepted by main. See [contract evolution](../../docs/CONTRACTS.md).

`DesktopSubmitResultSchema` validates either v1 admission or the narrow main-only `pending_journal_full` result (`admission: "not_attempted"`, `persisted: false`). Filesystem uncertainty cannot use that result. The main-only list also carries a nullable fixed selection warning. Legacy Engine/HTTP envelopes remain unchanged.
