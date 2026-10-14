# Shared contracts

Zod runtime schemas define health, message submission, and the ephemeral runtime-unavailable error envelope. TypeScript types derive from the schemas. The package contains no engine, provider, or database implementation. See [protocol](../../docs/CONTRACTS.md) for wire fields and limits.

`pnpm test` runs JSON roundtrip and rejection tests. `pnpm --filter @wivyn/contracts build` emits JavaScript and declarations into ignored `dist/`. Development uses the `development` export condition to read source; compiled consumers use `dist/` after a root build.
