# Wivyn

> Grows with you.

Wivyn is a local-first personal AI agent project. This build is a runnable connection skeleton for [Issue #1](https://github.com/Yeman-sker/Wivyn/issues/1). It verifies a real local engine connection. It does not run a model, persist conversations, or execute tools. See [Status](docs/STATUS.md) for delivered and planned capabilities.

## Run locally

Use Node.js **22.22.3** and pnpm **10.6.0**. `.node-version` and `packageManager` pin these versions. With Corepack available, run `corepack enable` and `corepack prepare pnpm@10.6.0 --activate`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [Wivyn locally](http://127.0.0.1:5173). Use this exact address, not `localhost`. The web app and engine bind to `127.0.0.1` on ports **5173** and **4318**. Both ports must be free. The GUI shows **Engine connected** after validating `/health`. It polls every three seconds, with a two-second request timeout. **Check connection** retries immediately.

Press Ctrl+C to stop both processes. Frontend source edits reload through Vite. Restart `pnpm dev` after engine or contract edits. The supervisor stops both services on startup failure or engine exit. Process-group cleanup is tested on macOS and runs in Linux CI; Windows lifecycle support is not validated.

To reproduce disconnected and recovered states independently, build first, then run `pnpm --filter @wivyn/web exec vite preview` in one terminal. With the engine stopped, open the GUI and verify **Engine disconnected**. Run `pnpm --filter @wivyn/engine start` in another terminal; the existing page reconnects automatically. Stop that engine to observe disconnection again. Stop preview before running `pnpm dev`. This build has no chat input because the runtime is unavailable. See the [browser evidence](docs/evidence/issue-1/README.md) for screenshots and verification details.

## Verify

```sh
node scripts/check-docs.mjs
pnpm typecheck
pnpm test
pnpm smoke
OPENAI_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build
pnpm bundle-check
```

Tests include schema roundtrips, a real loopback API, invalid JSON and schemas, rejected origins and DNS-rebinding hosts, body limits, and dev lifecycle failures. Lifecycle tests need ports 5173 and 4318 free. The bundle check verifies that injected test keys are absent from generated assets. No credentials are needed; do not set provider keys for this skeleton.

After building, `pnpm --filter @wivyn/engine start` runs the compiled engine. `pnpm --filter @wivyn/web exec vite preview` serves the built frontend at the same allowed origin. These two production-preview commands run separately. Vite currently emits nonfatal annotation warnings from Zod 4.6.7 during build; generated assets still pass build and bundle checks.

## Repository layout

```text
apps/web/                 React and Vite connection UI
apps/engine/              Node HTTP health endpoint and typed rejection stub
packages/contracts/       Zod schemas and schema-derived transport types
packages/evals/           Evaluation placeholder, not implemented
scripts/                  Docs, API smoke, dev lifecycle, and bundle checks
```

## Boundaries and next steps

The GUI imports only the shared contract package. Only the engine may own future SQLite state. Pi Durable, streaming, authentication, approvals, tools, and desktop packaging remain deferred. The stub returns HTTP 501 for validated messages and never admits work. It does not promise retry deduplication or durable ordering. No performance claims are made.

Read [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md) before contributing. GitHub Issues define scope. Changes require tests, truthful documentation, and an owner-reviewed PR. Do not automatically merge or deploy.
