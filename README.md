# Wivyn

> Grows with you.

Wivyn is a **desktop-first**, local-first personal AI agent. The chosen product direction is **Electron + React/TypeScript**, validated through **real Electron Playwright E2E**, with an independent **Node.js/TypeScript + Pi Durable/Pi AI + SQLite** Engine. The v2 app includes conversations, file configuration, computer tools and Activity. Inbox, Routines and background Tasks remain frozen and hidden; installer/release packaging remains deferred. The durable Engine is already merged via [PR #4](https://github.com/Yeman-sker/Wivyn/pull/4); Vite serves development-only synthetic component previews. See [Desktop](docs/DESKTOP.md), [E2E](docs/E2E.md), and [Status](docs/STATUS.md).

## Configure the model and extensions

Settings now has 模型, Vines, Graft and 关于. Save a model in the app to apply it immediately and persist it privately in `~/.wivyn/config.json`. Skills are files available by default; Vines hot-load Pi Durable extensions; Web and MCP use home configuration without grants. See [file configuration](docs/FILE-CONFIGURATION.md) for formats, behavior and limits. The obsolete HTTP and file Action adapters have been removed.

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

Only the Engine loads `.env`; use the existing opt-in provider settings below. Keyless startup opens the window and reads history with sending disabled. Desktop defaults to Electron userData/engine-v2; set an absolute `WIVYN_DATA_DIRECTORY` to override it. Development builds local assets with the same security settings as E2E and requires restart after edits. See [host instructions](apps/desktop/README.md), [test protocol](docs/E2E.md), and evidence. Playwright Electron automation is experimental. Native renderer migration requires measurement and equivalent E2E coverage.

Use the compact sidebar to create/select conversations, rename them, or archive/restore their history. A switch preserves each in-window draft and leaves Engine work running. Startup restores the saved selection or opens the newest active conversation when none is saved. Ordinary unsent drafts are not saved on quit. The Engine starts fresh under v2.

## Wivyn's computer and home ([ADR-0014](docs/DECISIONS/0014-v2-architecture.md))

Every conversation has a real computer: Pi Durable's `read`, `write`, `edit` and `bash`, with no approval step. Tools start in the conversation's selected project directory, or the owner's home directory. Use 新建项目对话 or the header's 选择项目目录 to open the system directory picker. **The agent can change or delete anything your user account can**; use git and the transcript to recover.

Wivyn's identity and memory live in plain files in `~/.wivyn` (override with `WIVYN_HOME`): `SOUL.md` (seeded on first start; who Wivyn is), `USER.md` (what Wivyn knows about you), `MEMORY.md` (lasting facts) and `projects/<name>-<hash>/MEMORY.md` (one project's conventions and pitfalls). They go into every prompt, the project memory only in that project, together with `AGENTS.md` or `CLAUDE.md` from the working directory. Wivyn edits them itself, and so can you ([ADR-0018](docs/DECISIONS/0018-hiraeth-memory.md)). Turning the hiraeth Vine off in Settings → Vines removes memory from the prompt. The desktop keeps its database in a fresh `engine-v2` directory; the old `engine` directory is not opened.

## Storage and recovery

Only Heartwood owns `rings.sqlite` and its WAL files in the desktop's `engine-v2` directory. Use an absolute `WIVYN_DATA_DIRECTORY` to override it. This private directory contains prompts, answers and runtime records. No v1 database or memory migration runs. Identity, skills and extensions live as files in the Wivyn home. The retained memory management adapter uses private IPC without sticky privacy flags. Export, retention and secure erasure remain unavailable.

An exclusive `engine.lock` directory prevents two engine writers. Graceful shutdown aborts an incomplete model call and closes storage before releasing ownership. On restart, configured engines resume pending input from the durable checkpoint; an unfinished model request may be sent again. Committed answers are reused. This is not an exactly-once guarantee for provider requests. SQLite uses upstream WAL with synchronous NORMAL; process-restart tests do not establish power-loss guarantees.

After a crash or SIGKILL, a stale lock deliberately blocks startup. Read `data/engine.lock/owner` and verify the recorded process is dead and no engine owns this data directory before removing only `data/engine.lock/owner` and the empty `data/engine.lock` directory. PID reuse requires manual investigation. Never remove SQLite or WAL files to clear a lock. Recovery without model configuration preserves readable history and leaves pending work awaiting configuration.

## Verify

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:renderer
pnpm smoke
OPENAI_API_KEY=wivyn-bundle-secret-sentinel WIVYN_MODEL_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build
pnpm bundle-check
pnpm e2e:isolated # macOS agents; xvfb-run -a pnpm e2e:desktop on Linux
node scripts/check-docs.mjs
```

Default tests require no credentials. They use a local deterministic HTTP provider with the actual Pi Durable Harness and SQLite, including answer settlement, idempotency, shutdown/reopen, interrupted generation, safe failures and private IPC boundaries. No real-provider quality or speed claim follows from these checks. Node 22 may print its SQLite experimental warning.

Real coding acceptance is tracked in WIVYN-34 and runs through Wivyn's own runtime. The old HTTP marker script has been removed.

## Repository layout and boundaries

`tests/desktop` holds the Electron smoke journeys, `tests/isolated` holds their Docker runner, and `tests/renderer` holds the browser regression for real Settings components. `pnpm test:renderer` runs that browser regression separately from `pnpm test`. The flat `scripts/` directory contains verification and launch commands.

`apps/desktop` contains Electron Main and preload; `apps/pergola` contains the desktop UI; `apps/heartwood` owns Pi Durable, provider configuration and SQLite; `packages/accord` contains strict app schemas. The GUI imports no Pi or database implementation. Heartwood exposes only the private Electron worker protocol. File Actions, workspace grants and the HTTP listener are removed.

Read [AGENTS.md](AGENTS.md) and the [documentation index](docs/README.md) before contributing. Linear issues define scope. Changes require tests and an owner-reviewed PR; no automatic merge or deployment.


Inbox, Routines, background Tasks, Run now, resident tray, notifications and the v1 memory store were deleted in WIVYN-75. Memory and proactive work return as Vines.
