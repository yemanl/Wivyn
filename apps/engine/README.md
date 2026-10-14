# Wivyn engine

The Node HTTP engine owns the Pi Durable Harness, explicit OpenAI-compatible provider, app admission document, and SQLite. `server.ts` preserves loopback HTTP boundaries; `agent.ts` translates durable state into app contracts; `provider.ts` validates engine-only environment settings. No tools or extensions are registered.

Use root `pnpm dev`, or after a build run `node --env-file-if-exists=.env apps/engine/dist/main.js` from the repository root. See the [root README](../../README.md) for provider setup, storage ownership, stale-lock recovery, and restart reproduction. The data path defaults to the current working directory's `data/`; set `WIVYN_DATA_DIRECTORY` explicitly when invoking from another directory.

[Contracts](../../docs/CONTRACTS.md) defines health, durable submission, and full snapshot polling. Service availability and model readiness are separate. Missing configuration leaves history readable and pending work paused. Provider failures map to a fixed code; runtime reports are suppressed to avoid logging prompts or provider errors.

`pnpm test` exercises the real Harness and SQLite against a deterministic local chat-completions HTTP endpoint. `pnpm smoke` exercises HTTP security and validation without provider access. Dependencies are pinned to Pi Durable, Pi AI, and Chord 1.2.0. Verify installed APIs before upgrades; the upstream runtime is experimental. SQLite's experimental warning in Node 22 is expected.

The gateway adapter uses conservative text-only settings (32,768 context tokens, 4,096 output tokens, reasoning disabled). Zero cost metadata is a placeholder, not a pricing assertion. It does not query provider capabilities; choose a compatible model.

## Native desktop PoC adapter

After `pnpm build`, the trusted desktop host launches `node apps/engine/dist/desktop.js` directly. This entry opens the same `openAgent()` and SQLite ownership lock as the HTTP adapter. It opens no listener. Set `WIVYN_DATA_DIRECTORY` to a private temporary directory for the PoC. Optional provider configuration remains in the child environment or an explicit Node `--env-file-if-exists` file. Rust receives no provider key.

The `@wivyn/contracts/desktop` schemas define strict v1 stdin/stdout JSON lines. Every envelope has a UUID `requestId`, allowlisted `type`, and strict `payload`. The first request must be `handshake`. Then `health`, `snapshot`, `submit`, and `shutdown` are available. Submit uses the envelope UUID as the durable admission idempotency key. Empty operations require `{}`. Responses keep the UUID and operation type, or return `error` with a fixed code. No Pi objects or raw runtime failures cross the boundary.

Each UTF-8 frame excluding its newline is at most 1 MiB in either direction. Oversized snapshots return `response_too_large`; the PoC does not paginate history. At most 32 waiting requests queue behind one executing operation. Partial input has a five-second deadline from the first byte, which additional chunks cannot extend. Individual operations, output writes, and graceful close also have five-second bounds. Unknown types, invalid UTF-8/JSON/schema, requests before handshake, repeated handshakes, oversized input, and queue overflow close the adapter with a sanitized diagnostic and exit code 1. They receive no uncorrelated protocol response. EOF and SIGINT/SIGTERM close SQLite and release the lock. A forced close deadline exits with code 1 and may leave a stale lock. Never automatically remove it.

Stdout contains only validated responses. Stderr contains fixed diagnostics and Node's SQLite experimental warning. `pnpm exec tsx --conditions=development --test apps/engine/src/desktop.test.ts packages/contracts/src/desktop.test.ts` spawns actual child engines and tests deterministic real Pi Durable generation, graceful restart, UUID retries, conflicts, single ownership, EOF shutdown, malformed/unknown/oversized input, queue overflow, and the partial-frame deadline without live credentials.
