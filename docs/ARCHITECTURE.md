# Architecture

Wivyn is an Electron app with three processes and one shared contract package. The installer and release packaging are deferred. See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [ADR-0014](DECISIONS/0014-v2-architecture.md), [DESKTOP](DESKTOP.md) and [E2E](E2E.md).

```text
Pergola (renderer, React)      sandboxed, no Node; typed Vine clients over window.wivyn
   │ preload: call(vine, method, input) and on(listener), nothing else
Main (apps/desktop)            window, CSP, sender/frame and envelope checks; serves the desktop Vine
   │ private utilityProcess port: call, reply, event, close
Heartwood (apps/heartwood)     one Pi Durable Harness, SQLite (rings.sqlite), provider config; serves the Vines
   │ Pi Durable extensions
Tendril · Mien · Ask · Turn changes · Vines · MCP · file Skills
```

## Heartwood

`agent.ts` opens one Harness over `rings.sqlite` under an exclusive `engine.lock`, installs the extensions into one registry and opens every registered conversation. Only Heartwood writes SQLite and only Heartwood sees provider keys. Shutdown stops wakes, drains operations, cancels unfinished generation, closes the Harness and then releases the lock. A stale lock after a crash needs manual recovery ([README](../README.md#storage-and-recovery)).

- **Conversations.** A Session document `wivyn.conversations` maps public UUIDs to native conversation IDs with title, times, archive flag and project. Native IDs never leave Heartwood. Each conversation keeps an admissions ledger, so a request ID admits at most one turn and an identical retry converges, including after restart. Creation is idempotent by a caller-chosen UUID.
- **Extensions.** Every conversation runs Tendril (`read`/`write`/`edit`/`bash` in the project directory), Mien (system prompt from `~/.wivyn` files and project instructions), Ask (`ask_owner`), Turn changes (per-turn file deltas), the hot-reloaded Vines in `~/.wivyn/extensions`, MCP servers from `mcp.json` with deferred discovery, and file Skills. Startup and every Vine change reconfigure all conversations with the current selection.
- **Projections.** `transcript.ts` turns native Rings into paged transcript items; `activity/` projects the live watch into bounded activity events; `conversation-pins.ts`, the composer and settings each own one small Session document or home file.
- **Channel.** `trellis/channel.ts` answers each call from Main exactly once and forwards Vine events; `trellis/host.ts` routes a call to the Vine it names. Calls run concurrently and each feature orders its own work. `built-ins.ts` serves the built-in Vines' contracts from the agent until WIVYN-78 splits them into Vines. The selected conversation is a Session document (`wivyn.selection`).

## Main

Main forks Heartwood, serves the renderer from `wivyn://app/` and carries one channel: it accepts a call only from the main frame of the one app window at the app URL, checks the envelope's shape and size, and forwards it. It knows no feature schema and keeps no feature state. It serves the `desktop` Vine itself (directory picker, opening links), because those need Electron.

## Pergola

Pergola imports no Electron, Pi Durable or SQLite code. It calls each Vine through a typed client (`lib/bridge.ts`) that validates input and replies with the Vine's contract, keeps UI state (tabs, drafts, reading positions, appearance) locally and renders tool items by content kind, never by tool name, so a new Vine's tool needs no UI change. See [apps/pergola](../apps/pergola/README.md).

## Accord

`@wivyn/accord` defines every boundary as zod schemas: the one call/reply/event envelope (`wire.ts`), `defineContract`/`createClient`/`implement` (`contract.ts`) and one contract per built-in Vine (`vines/`). A failure crosses the channel only as a code. See [CONTRACTS](CONTRACTS.md).

## Recovery

Polling reconnects: the renderer re-reads the snapshot and never infers completion from an acknowledgement. A lost send reply is decided by the next snapshot; if the turn is not there, the owner may resend it unchanged, and the admissions ledger keeps a request ID to one turn. An unfinished model call may repeat, but request IDs prevent duplicate committed turns. Tool replay follows each tool's declared replay policy. Transport bounds (64 in flight, 30 s timeouts, byte caps) are safety limits, not performance claims.

## Trellis (being built)

[ADR-0017](DECISIONS/0017-trellis.md) makes every feature, built-in or from `~/.wivyn/extensions`, a Vine: a Pi Durable extension plus RPC methods, events, an api for other Vines and a lifecycle. M4.5 builds it. The one `call`/`on` channel is done (WIVYN-77): adding a method now means editing its contract, the code that serves it and the screen that calls it, never Main, preload or the worker service. Still to come: Heartwood as Trellis plus built-in Vines (WIVYN-78), Pergola's Vine registry (WIVYN-79) and the authoring package (WIVYN-80). This page is rewritten as each step lands.
