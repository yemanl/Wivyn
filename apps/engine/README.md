# Wivyn engine

The Node HTTP engine owns the Pi Durable Harness, explicit OpenAI-compatible provider, app admission document, and SQLite. `server.ts` preserves loopback HTTP boundaries; `agent.ts` translates durable state into app contracts; `provider.ts` validates engine-only environment settings. No tools or extensions are registered.

Use root `pnpm dev`, or after a build run `node --env-file-if-exists=.env apps/engine/dist/main.js` from the repository root. See the [root README](../../README.md) for provider setup, storage ownership, stale-lock recovery, and restart reproduction. The data path defaults to the current working directory's `data/`; set `WIVYN_DATA_DIRECTORY` explicitly when invoking from another directory.

[Contracts](../../docs/CONTRACTS.md) defines health, durable submission, and full snapshot polling. Service availability and model readiness are separate. Missing configuration leaves history readable and pending work paused. Provider failures map to a fixed code; runtime reports are suppressed to avoid logging prompts or provider errors.

`pnpm test` exercises the real Harness and SQLite against a deterministic local chat-completions HTTP endpoint. `pnpm smoke` exercises HTTP security and validation without provider access. Dependencies are pinned to Pi Durable, Pi AI, and Chord 1.2.0. Verify installed APIs before upgrades; the upstream runtime is experimental. SQLite's experimental warning in Node 22 is expected.

The gateway adapter uses conservative text-only settings (32,768 context tokens, 4,096 output tokens, reasoning disabled). Zero cost metadata is a placeholder, not a pricing assertion. It does not query provider capabilities; choose a compatible model.

## Electron private entry

`src/desktop.ts` is the built ESM utility-process entrypoint. It calls the same `openAgent` as HTTP, accepts strict versioned message-port DTOs, returns fixed safe errors, and closes the actual Harness before exiting. It starts no HTTP listener. Main selects an app-local private data directory; Engine alone loads `.env`, owns credentials and writes SQLite. Actual Electron tests exercise this path on the pinned embedded Node version, including graceful termination during unfinished model work. See [desktop host](../desktop/README.md).
