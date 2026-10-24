# Wivyn

> Grows with you.

Wivyn is a **desktop-first**, local-first personal AI agent. The chosen product direction is **Electron + React/TypeScript**, validated through **real Electron Playwright E2E**, with an independent **Node.js/TypeScript + Pi Durable/Pi AI + SQLite** Engine. Merged PR #61 includes private Web, opt-in trusted local MCP and bounded background Tasks alongside conversations, Memory, Skills, Actions and Activity; installer/release packaging remains deferred. The durable Engine is already merged via [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4); the existing Vite browser page remains a temporary **development-only connection diagnostic**. See [Desktop](docs/DESKTOP.md), [E2E](docs/E2E.md), and [Status](docs/STATUS.md).

## Configure the model and extensions

Settings now has 模型, Vines, Graft and 关于. Save a model in the app to apply it immediately and persist it privately in `~/.wivyn/config.json`. Skills are files available by default; Vines hot-load Pi Durable extensions; Web and MCP use home configuration without grants. See [file configuration](docs/FILE-CONFIGURATION.md) for formats, behavior and limits. Older setup sections below describe retained legacy adapters.

## Run the Electron desktop

- Desktop window: Electron main process + local React renderer; not a website or browser tab.
- Agent: Node.js + strict TypeScript + mandatory **Pi Durable/Pi AI**; SQLite is Engine-owned.
- Test gate: build and launch a **real Electron app** via Playwright in CI; submit a deterministic fake-provider turn, verify durable answer and restart recovery, record screenshots/traces.
- Dev isolation: `contextIsolation`, renderer sandbox, disabled Node integration, restricted preload IPC, Engine-only secrets.

```sh
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm dev:desktop
# Offline full Electron + Pi Durable E2E, isolated from the Mac desktop:
pnpm e2e:isolated
# Linux with a virtual display:
xvfb-run -a pnpm e2e:desktop
```

Only the Engine loads `.env`; use the existing opt-in provider settings below. Keyless startup opens the window and reads history with sending disabled. Desktop defaults to Electron userData/engine; set an absolute `WIVYN_DATA_DIRECTORY` to override it. Development builds local assets with the same security settings as E2E and requires restart after edits. See [host instructions](apps/desktop/README.md), [test protocol](docs/E2E.md), and evidence. Playwright Electron automation is experimental. Native renderer migration requires measurement and equivalent E2E coverage.

Use the compact sidebar to create/select conversations, rename them, or archive/restore their history. A switch preserves each in-window draft and leaves Engine work running. Startup restores the saved selection or opens the newest active conversation when none is saved. Ordinary unsent drafts are not saved on quit. Old root history and ambiguous submissions migrate automatically without changing UUIDs. See migration/recovery evidence.

## Run the Engine's HTTP diagnostic locally

Use Node.js **22.22.3** and pnpm **10.6.0**. With Corepack available, run `corepack enable` and `corepack prepare pnpm@10.6.0 --activate`.

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm dev
```

**This HTTP mode is unauthenticated and for non-private diagnostics only.** Its conversations have the same ungated computer as the desktop. It is slated for removal (WIVYN-33). Host and Origin checks are not client authentication.

The Engine binds to `127.0.0.1:4318`; the port must be free. Ctrl+C stops it. Restart after engine, contract, or environment edits.

Model access is opt-in. Edit ignored `.env`: set `WIVYN_MODEL_ENABLED=1`, an explicit OpenAI-compatible chat-completions base URL, model ID, and `WIVYN_MODEL_API_KEY`. The example targets a user-managed local gateway; Wivyn does not install or configure that gateway. Only the engine child loads `.env`. Missing keys leave the agent `not_configured`; malformed settings produce `misconfigured`. Neither state executes pending work. Ambient `OPENAI_API_KEY` is ignored. The configured gateway receives conversation context when model access is enabled. HTTPS is required except for explicit `127.0.0.1` gateways.

## Wivyn's computer and home ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md))

Every conversation has a real computer: Pi Durable's `read`, `write`, `edit` and `bash`, with no approval step. Tools start in the conversation's selected project directory, or the owner's home directory. Use 新建项目对话 or the header's 选择项目目录 to open the system directory picker. **The agent can change or delete anything your user account can**; use git and the transcript to recover.

Wivyn's identity lives in plain files in `~/.wivyn` (override with `WIVYN_HOME`): `SOUL.md` (seeded on first start; who Wivyn is) and `USER.md` (what Wivyn knows about you). Both go into every prompt, together with `AGENTS.md` or `CLAUDE.md` from the working directory. Wivyn may edit them itself. The desktop keeps its database in a fresh `engine-v2` directory; the old `engine` directory is not opened.

## Exercise a conversation

For a **never-granted HTTP diagnostic database**, read the app-owned UUID from `GET /conversation`, then submit a public synthetic prompt with a fresh UUID request ID:

```sh
curl --fail http://127.0.0.1:4318/conversation
curl --fail http://127.0.0.1:4318/messages \
  -H 'Content-Type: application/json' \
  -d '{"schemaVersion":1,"conversationId":"<UUID from snapshot>","requestId":"<fresh UUID>","message":"Reply with a short greeting."}'
curl --fail http://127.0.0.1:4318/conversation
```

HTTP 202 means the input is durable, not that generation has finished. Poll until its outcome becomes `answered` or `failed`. Restart the engine with the same data directory and read the snapshot again: conversation identity, input order, and committed answers remain. Retry an identical request ID and message to recover an ambiguous response without another turn. A changed message with that ID returns 409. [Contracts](docs/CONTRACTS.md) defines the exact behavior.

## Storage and recovery

Only the engine owns `data/rings.sqlite` and its WAL files. Use an absolute `WIVYN_DATA_DIRECTORY` to keep a stable location across commands. The default is `data/` relative to the engine working directory; root `pnpm dev` uses the repository root. Treat this directory as private: it contains prompts, answers, and internal runtime records. It is ignored by Git. The Electron **Memories** panel supports manual list/search/create/edit/active-delete, including keyless management. Memory is shared across native conversations; retrieval may send selected content to the configured model provider. Any database that ever stored memory requires private Desktop IPC, even after active deletion. Export, retention and secure erasure remain unavailable; see [memory privacy](docs/SECURITY.md#p1-002d-memory-privacy-boundary).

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
pnpm e2e:isolated # macOS agents; xvfb-run -a pnpm e2e:desktop on Linux
node scripts/check-docs.mjs
```

Default tests require no credentials. They use a local deterministic HTTP provider with the actual Pi Durable Harness and SQLite, including answer settlement, idempotency, shutdown/reopen, interrupted generation, safe failures, HTTP boundaries, and process lifecycle. No real-provider quality or speed claim follows from these checks. Lifecycle tests need the fixed dev ports free. Node 22 may print its SQLite experimental warning.

To exercise a configured real provider explicitly, stop the dev server and run `node --env-file=.env scripts/real-provider-check.mjs`. It sends one synthetic prompt, checks the committed answer across two engine processes, retries the same request, and removes its temporary database. Port 4318 must be free. It outputs synthetic IDs and an answer hash without printing the key or provider diagnostics. See the recorded restart evidence.

After building, `node --env-file-if-exists=.env apps/heartwood/dist/main.js` from the repository root runs the built Engine the same way.

## Repository layout and boundaries

`apps/desktop` contains Electron main/preload; `apps/pergola` contains the desktop UI, being rewritten (ADR-0011); `apps/heartwood` owns HTTP, the Pi adapter, provider configuration, and SQLite; `packages/accord` contains strict app schemas; `packages/evals` remains a placeholder. The GUI imports no Pi or database implementation. Snapshot polling reconnects from current committed state; no streamed deltas or replay cursor are promised. Opt-in read-only workspace tools are implemented for Issue #19; durable multi-conversation management is implemented for Issue #21; exact text Action approvals are implemented; desktop release packaging remains follow-up work. The private Electron worker port is separate from the HTTP diagnostic adapter.

Read [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md) before contributing. Linear issues define scope. Changes require tests and an owner-reviewed PR; no automatic merge or deployment.


P1-006D connects the merged [Routines, task lifecycle/results and Inbox modules](docs/P1-006-CONTRACT.md) on the integration branch. Open **Routines & inbox** to discover chat proposals, review/confirm precise time/zone/instructions/tools/allowance, manage plans and paged tasks, and inspect persistent Inbox updates. Ask private chat to propose a one-time, daily or weekly plan; viewing a proposal never enables it. Tool or definition changes create a fresh owner-confirmed preview. Result follow-up stages untrusted context in the normal draft and waits for Send.

Resident mode and generic notifications default OFF independently in Settings. With a working opted-in tray, window close keeps the same Engine; activate reopens only the Renderer. Full Quit stops execution until reopen; Wivyn does not start at login or run while asleep. Native OS tray/permission/power behavior remains a platform follow-up. See [current status](docs/STATUS.md) and connected/actual Electron evidence; owner acceptance of #67/#62 remains pending.
