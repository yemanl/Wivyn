# Architecture

> **Partly outdated.** [ADR-0019](DECISIONS/0019-native-core.md) replaces Electron with a native macOS app, the plugin host with a fixed core and the wisteria names with plain ones. Rewritten as that lands.

Wivyn is an Electron app with three processes and one shared contract package. The installer and release packaging are deferred. See [ADR-0006](DECISIONS/0006-electron-desktop-e2e.md), [ADR-0014](DECISIONS/0014-v2-architecture.md), [DESKTOP](DESKTOP.md) and [E2E](E2E.md).

```text
Pergola (renderer, React)      sandboxed, no Node; typed Vine clients over window.wivyn
   │ preload: call(vine, method, input) and on(listener), nothing else
Main (apps/desktop)            window, CSP, sender/frame and envelope checks; serves the desktop Vine
   │ private utilityProcess port: call, reply, event, close
Heartwood (apps/heartwood)     Trellis: one Pi Durable Harness, SQLite (rings.sqlite); routes calls to the Vines
   │ Vines: a Pi Durable extension plus methods, events, an api and a lifecycle
mien · tendril · ask · mcp · graft · burgeon · changes · models · pins · title · activity · conversations · ~/.wivyn/extensions
```

## Heartwood

Heartwood is Trellis plus the built-in Vines ([ADR-0017](DECISIONS/0017-trellis.md), [apps/heartwood](../apps/heartwood/README.md)). Trellis locks `engine.lock`, defines every Vine, installs them all into one Pi Durable registry, opens one Harness over `rings.sqlite` and starts the Vines in order; it knows no feature. Only Heartwood writes SQLite and only Heartwood sees provider keys. Close waits for running calls, stops the Vines in reverse order, closes the Harness and then releases the lock. A stale lock after a crash needs manual recovery ([README](../README.md#storage-and-recovery)).

- **Conversations.** A Session document `wivyn.conversations` maps public UUIDs to native conversation IDs with title, times, archive flag and project. Native IDs never leave Heartwood. Each conversation keeps an admissions ledger, so a request ID admits at most one turn and an identical retry converges, including after restart. Creation is idempotent by a caller-chosen UUID.
- **Vines.** Every feature is a Vine, built in (`apps/heartwood/src/vines/`) or written by the owner or Wivyn in `~/.wivyn/extensions` and hot-replaced. Every conversation runs every running Vine's sections, tools and hooks. The owner switches any Vine that is not essential off or on in Settings → Vines (`~/.wivyn/vines.json`), without a restart; a Vine that `requires` another is off while that one is. A Vine that merely works better with another checks `ctx.has(name)`. Vines cooperate through each other's api (`ctx.use(name)`) and through contribution points (`contributes` and `ctx.contributions(point)`), never through imports: the Vine that offers an api or owns a point declares its type by name in `@wivyn/vine`'s `VineApis` or `ContributionPoints`, so the name alone gives the type. They also cooperate through tool metadata: a tool declares its `effect` (`none`, `files`, otherwise unknown), and a Vine may wrap every tool with one effect. The changes Vine observes every `files` tool this way; the conversations Vine marks any turn that ran an unknown-effect tool as incomplete.
- **Projections.** The conversations Vine turns native Rings into paged transcript items; the activity Vine projects the live watch into bounded activity events; the pins, models and graft Vines each own one small Session document or home file.
- **Channel.** `trellis/channel.ts` answers each call from Main exactly once and forwards Vine events; Trellis validates each call against the named Vine's method table. Calls run concurrently and each Vine orders its own work. The selected conversation is a Session document (`wivyn.selection`).

## Main

Main forks Heartwood, serves the renderer from `wivyn://app/` and carries one channel: it accepts a call only from the main frame of the one app window at the app URL, checks the envelope's shape and size, and forwards it. It knows no feature schema and keeps no feature state. It serves the `desktop` Vine itself (directory picker, opening links), because those need Electron.

## Pergola

Pergola imports no Electron, Pi Durable or SQLite code. It calls each Vine through a typed client built from the Vine's contract (`vineClient` in `lib/bridge.ts`), which validates input and replies, reads its events with `listen`, and keeps UI state (tabs, drafts, reading positions, appearance) locally. A Vine's part in the window lives in `src/vines/<name>/`, which makes its own client in `client.ts`, and is listed in `src/vines/registry.ts`: views for its tools by tool name (the ask card is one), its Settings sections, its pages, each a sidebar link above the conversations (hiraeth's 记忆 is one), what it puts in the composer, above the input (todo's task list) or beside the project and model (plan's 先规划), what it offers in the composer's menu for `@` where a word starts or `/` at the start of a message (tendril's files, graft's Skills, and the 命令 plan, rewind and conversations share), what it offers on the owner's messages (rewind's 回到这里之前), and its panels beside the conversation, each opened from a button at the end of the title bar (review's 审阅, processes' 终端). A tool view either takes a call out of the trace as a card of its own (`Call`, the task card) or keeps it a trace row in the Vine's words, opening to its own body (`row`, the background process reads). A Vine's view can send a message as the owner through the workspace's `send`, as the plan card's 执行 does, and open a panel through `openPanel`, as a process row's 在终端中查看 does. The task Vine's view reads a subagent's child conversation through the same `snapshot` as any transcript. Settings shows a Vine's sections and the sidebar its pages only while it runs; tool views stay, so earlier turns read as they did. The shell, Settings and the transcript read the registry and name no Vine. A tool without a view is a trace row chosen by its content kind, so a new Vine's tool needs no UI change. See [apps/pergola](../apps/pergola/README.md).

## Accord

`@wivyn/accord` defines every boundary as zod schemas: the one call/reply/event envelope (`wire.ts`), `defineContract`/`createClient`/`implement` (`contract.ts`) and one contract per built-in Vine (`vines/`). A failure crosses the channel only as a code. See [CONTRACTS](CONTRACTS.md).

## Recovery

Polling reconnects: the renderer re-reads the snapshot and never infers completion from an acknowledgement. A lost send reply is decided by the next snapshot; if the turn is not there, the owner may resend it unchanged, and the admissions ledger keeps a request ID to one turn. An unfinished model call may repeat, but request IDs prevent duplicate committed turns. Tool replay follows each tool's declared replay policy. Transport bounds (64 in flight, 30 s timeouts, byte caps) are safety limits, not performance claims.

## Trellis (being built)

[ADR-0017](DECISIONS/0017-trellis.md) makes every feature, built-in or from `~/.wivyn/extensions`, a Vine. M4.5 builds it. Done: the one `call`/`on` channel (WIVYN-77), Heartwood as Trellis plus built-in Vines (WIVYN-78) and Pergola's Vine registry (WIVYN-79). Adding a method means editing its contract and the Vine that serves it, never Main, preload or Trellis; a user Vine can serve methods and events too. Adding a window part means one folder under `apps/pergola/src/vines/` and one line in its registry. A Vine is written with `@wivyn/vine` (`packages/vine`, guide in [VINES](VINES.md)), the same module for built-in and user Vines (WIVYN-80). This page is rewritten as each step lands.

Memory follows the same rule ([ADR-0018](DECISIONS/0018-hiraeth-memory.md)). It is Markdown files in the home, kept by two built-in Vines: `hiraeth` puts the curated files in every prompt and indexes all of them in its own SQLite file under `~/.wivyn/vines/hiraeth`, and `vesper` writes notes before compaction and consolidates them once a day. Neither one needs a change to Trellis, Main or preload, and turning both off removes memory.
