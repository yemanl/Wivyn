# Shared contracts

Strict Zod runtime schemas define health, submission, durable admission, request outcome, and conversation snapshots with explicitly ephemeral progress. TypeScript types derive from those schemas. This package contains no Pi, provider, or database implementation. See [protocol](../../docs/CONTRACTS.md) for fields, retry semantics, limits, and reconnection.

`pnpm test` runs JSON roundtrip and rejection tests. `pnpm --filter @wivyn/contracts build` emits JavaScript and declarations into ignored `dist/`. Development uses the `development` export condition to read source; compiled consumers use `dist/` after a root build.

The isolated `@wivyn/contracts/desktop` export defines the native PoC JSON-line envelopes. Request/response schemas use a discriminated operation type, UUID correlation, strict operation payloads, and fixed error codes. The frame cap is 1 MiB and the pending queue cap is 32. Existing HTTP contracts remain unchanged. The [engine README](../../apps/engine/README.md#native-desktop-poc-adapter) documents lifecycle, admission UUID retry semantics, and rejection behavior.
