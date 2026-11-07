# Architecture

Wivyn is an Electron app with three processes and one shared contract package. The installer and release packaging are deferred. See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [ADR-0014](DECISIONS/0014-v2-architecture.md), [DESKTOP](DESKTOP.md) and [E2E](E2E.md).

```text
Pergola (renderer, React)      sandboxed, no Node; talks only to window.wivyn
   │ preload: typed DesktopBridge, replies validated with Accord
Main (apps/desktop)            window, CSP, sender/frame checks, pending journal, selection
   │ private utilityProcess port, correlation UUIDs, Accord envelopes
Heartwood (apps/heartwood)     one Pi Durable Harness, SQLite (rings.sqlite), provider config
   │ Pi Durable extensions
Tendril · Mien · Ask · Turn changes · Vines · MCP · file Skills
```

## Heartwood

`agent.ts` opens one Harness over `rings.sqlite` under an exclusive `engine.lock`, installs the extensions into one registry and opens every registered conversation. Only Heartwood writes SQLite and only Heartwood sees provider keys. Shutdown stops wakes, drains operations, cancels unfinished generation, closes the Harness and then releases the lock. A stale lock after a crash needs manual recovery ([README](../README.md#storage-and-recovery)).

- **Conversations.** A Session document `wivyn.conversations` maps public UUIDs to native conversation IDs with title, times, archive flag and project. Native IDs never leave Heartwood. Each conversation keeps an admissions ledger, so a request ID admits at most one turn and an identical retry converges, including after restart. Creation is idempotent by a caller-chosen UUID.
- **Extensions.** Every conversation runs Tendril (`read`/`write`/`edit`/`bash` in the project directory), Mien (system prompt from `~/.wivyn` files and project instructions), Ask (`ask_owner`), Turn changes (per-turn file deltas), the hot-reloaded Vines in `~/.wivyn/extensions`, MCP servers from `mcp.json` with deferred discovery, and file Skills. Startup and every Vine change reconfigure all conversations with the current selection.
- **Projections.** `transcript.ts` turns native Rings into paged transcript items; `activity/` projects the live watch into bounded activity events; `conversation-pins.ts`, the composer and settings each own one small Session document or home file.
- **Service.** `desktop-service.ts` validates each worker request with Accord, runs probes, pins and cancel beside the queue and everything else through one serialized queue, and replies with fixed safe error codes.

## Main

Main forks Heartwood, serves the renderer from `wivyn://app/` and checks every IPC call: the sender must be the main frame of the one app window at the app URL, the argument count exact and the payload valid. It saves each submission to `desktop-pending.json` before forwarding it, so an ambiguous reply can be resolved against the next snapshot instead of guessed, and it persists the selected conversation. Both files are mode 0600 and fail closed when corrupt.

## Pergola

Pergola imports no Electron, Pi Durable or SQLite code. It reads conversations, transcripts, activity, pins, the composer and settings through `window.wivyn`, keeps UI state (tabs, drafts, reading positions, appearance) locally and renders tool items by content kind, never by tool name, so a new Vine's tool needs no UI change. See [apps/pergola](../apps/pergola/README.md).

## Accord

`@wivyn/accord` defines every boundary as zod schemas: the worker envelopes by `schemaVersion`, the `DesktopBridge`, and each feature's request and reply. Replies are bound to their request's correlation id and kind. See [CONTRACTS](CONTRACTS.md).

## Recovery

Polling reconnects: the renderer re-reads the snapshot and never infers completion from an acknowledgement. An unfinished model call may repeat, but request IDs and the admissions ledger prevent duplicate committed turns. Tool replay follows each tool's declared replay policy. Transport bounds (64 in flight, 5 s timeouts, byte caps) are safety limits, not performance claims.

## Trellis (being built)

Every UI-facing feature still needs bespoke wiring in six places: `agent.ts`, `desktop-service.ts`, an Accord schema version, a Main handler, a preload method and a Pergola surface. [ADR-0017](DECISIONS/0017-trellis.md) replaces this with Trellis, a plugin host where every feature, built-in or from `~/.wivyn/extensions`, is a Vine: a Pi Durable extension plus RPC methods, events, an api for other Vines and a lifecycle, reached from Pergola through one `call`/`on` channel. M4.5 builds it: the generic channel (WIVYN-77), Heartwood as Trellis plus built-in Vines (WIVYN-78), Pergola's Vine registry (WIVYN-79) and the authoring package (WIVYN-80). This page is rewritten as each step lands.
