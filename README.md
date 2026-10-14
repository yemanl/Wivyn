# Wivyn

> Grows with you.

Wivyn is a **native-desktop-first** local personal AI agent project. The existing [P0-002 engine](https://github.com/Yeman-sker/Wivyn/pull/4) runs Pi Durable/SQLite in Node.js/TypeScript. **Rust + GPUI** is the [preferred candidate native Desktop architecture](docs/DESKTOP.md), **not yet approved for product adoption** after the first PoC reported No-Go (see [PR #10](https://github.com/Yeman-sker/Wivyn/pull/10) and [follow-up #11](https://github.com/Yeman-sker/Wivyn/issues/11)). The existing React/Vite view is a temporary browser-based engineering diagnostic, not the end-user product. The browser remains a connection diagnostic; use the HTTP API for conversations. See [Status](docs/STATUS.md) for evidence and limitations.

## Desktop engineering direction

- Native desktop UI candidate: Rust + GPUI (under native IME/accessibility/scrolling validation); the owner does not want a WebView/browser-based product, but GPUI is not yet a shipped/adopted renderer.
- Agent Engine: Node.js + TypeScript + **Pi Durable** + SQLite; do not replace Pi Durable with Rig or a Rust agent framework.
- Target app-to-engine boundary: locally supervised child process with strict, versioned IPC; begin with bounded stdio framing in a PoC.
- See [DESKTOP](docs/DESKTOP.md), [ADR-0006](docs/DECISIONS/0006-native-desktop-gpui.md), and [performance gates](docs/PERFORMANCE.md). No native product implementation is claimed yet.

## Run existing development scaffold locally

Use Node.js **22.22.3** and pnpm **10.6.0**. With Corepack available, run `corepack enable` and `corepack prepare pnpm@10.6.0 --activate`.

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm dev
```

Open [Wivyn locally](http://127.0.0.1:5173). Use this exact address. The GUI and engine bind to `127.0.0.1` on ports **5173** and **4318**; both ports must be free. The GUI polls health, offers **Check connection**, and reports agent readiness separately from engine availability. Ctrl+C stops both services. Restart after engine, contract, or environment edits. macOS lifecycle is tested; Linux is configured in CI; Windows is unverified.

Model access is opt-in. Edit ignored `.env`: set `WIVYN_MODEL_ENABLED=1`, an explicit OpenAI-compatible chat-completions base URL, model ID, and `WIVYN_MODEL_API_KEY`. The example targets a user-managed local gateway; Wivyn does not install or configure that gateway. Only the engine child loads `.env`. Missing keys leave the agent `not_configured`; malformed settings produce `misconfigured`. Neither state executes pending work. Ambient `OPENAI_API_KEY` is ignored. The configured gateway receives conversation context when model access is enabled. HTTPS is required except for explicit `127.0.0.1` gateways.

## Exercise a conversation

Read the app-owned UUID from `GET /conversation`, then submit a public synthetic prompt with a fresh UUID request ID:

```sh
curl --fail http://127.0.0.1:4318/conversation
curl --fail http://127.0.0.1:4318/messages \
  -H 'Content-Type: application/json' \
  -d '{"schemaVersion":1,"conversationId":"<UUID from snapshot>","requestId":"<fresh UUID>","message":"Reply with a short greeting."}'
curl --fail http://127.0.0.1:4318/conversation
```

HTTP 202 means the input is durable, not that generation has finished. Poll until its outcome becomes `answered` or `failed`. Restart the engine with the same data directory and read the snapshot again: conversation identity, input order, and committed answers remain. Retry an identical request ID and message to recover an ambiguous response without another turn. A changed message with that ID returns 409. [Contracts](docs/CONTRACTS.md) defines the exact behavior.

## Storage and recovery

Only the engine owns `data/session.sqlite` and its WAL files. Use an absolute `WIVYN_DATA_DIRECTORY` to keep a stable location across commands. The default is `data/` relative to the engine working directory; root `pnpm dev` uses the repository root. Treat this directory as private: it contains prompts, answers, and internal runtime records. It is ignored by Git. There is no export, retention, or memory UI yet.

An exclusive `engine.lock` directory prevents two engine writers. Graceful shutdown aborts an incomplete model call and closes storage before releasing ownership. On restart, configured engines resume pending input from the durable checkpoint; an unfinished model request may be sent again. Committed answers are reused. This is not an exactly-once guarantee for provider requests. SQLite uses upstream WAL with synchronous NORMAL; process-restart tests do not establish power-loss guarantees.

After a crash or SIGKILL, a stale lock deliberately blocks startup. Read `data/engine.lock/owner` and verify the recorded process is dead and no engine owns this data directory before removing only `data/engine.lock/owner` and the empty `data/engine.lock` directory. PID reuse requires manual investigation. Never remove SQLite or WAL files to clear a lock. Recovery without model configuration preserves readable history and leaves pending work awaiting configuration.

## Verify

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm smoke
OPENAI_API_KEY=wivyn-bundle-secret-sentinel WIVYN_MODEL_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
```

Default tests require no credentials. They use a local deterministic HTTP provider with the actual Pi Durable Harness and SQLite, including answer settlement, idempotency, shutdown/reopen, interrupted generation, safe failures, HTTP boundaries, and process lifecycle. No real-provider quality or speed claim follows from these checks. Lifecycle tests need the fixed dev ports free. Node 22 may print its SQLite experimental warning.

To exercise a configured real provider explicitly, stop the dev server and run `node --env-file=.env scripts/real-provider-check.mjs`. It sends one synthetic prompt, checks the committed answer across two engine processes, retries the same request, and removes its temporary database. Port 4318 must be free. It outputs synthetic IDs and an answer hash without printing the key or provider diagnostics. See the [recorded restart evidence](docs/evidence/issue-3/README.md).

After building, run `node --env-file-if-exists=.env apps/engine/dist/main.js` from the repository root, and `pnpm --filter @wivyn/web exec vite preview` separately. The GUI still has no chat composer. Vite emits nonfatal Zod annotation warnings; assets must still pass the bundle sentinel check.

## Repository layout and boundaries

`apps/web` contains React/Vite diagnostics; `apps/engine` owns HTTP, the Pi adapter, provider configuration, and SQLite; `packages/contracts` contains strict app schemas; `packages/evals` remains a placeholder. The GUI imports no Pi or database implementation. Snapshot polling reconnects from current committed state; no streamed deltas or replay cursor are promised. Tools, approvals, authentication, multiple conversations, and desktop packaging remain follow-up work.

Read [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md) before contributing. GitHub Issues define scope. Changes require tests and an owner-reviewed PR; no automatic merge or deployment.
