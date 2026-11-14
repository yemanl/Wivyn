# ADR-0017: Trellis — everything is a Vine

> **Superseded** by [ADR-0019](0019-native-core.md) (accepted, 2026-11-13): Wivyn is no longer a plugin platform. The one channel and the shape of a module stay; the dynamic plugin host, switches and user Vines go; name-typed `use(name)` and contribution points stay, resolved once over the fixed module table.

Status: accepted, 2026-11-07 (owner authorised the M4.5 plan on [WIVYN-76](https://linear.app/yeman/issue/WIVYN-76) and asked for it to be carried out without further review). Builds on [ADR-0014](0014-v2-architecture.md).

## Context

ADR-0014 said "everything else a plugin", and the model-facing half became plugin-shaped: a Vine in `~/.wivyn/extensions` is a Pi Durable `Extension` that is hot-replaced while Wivyn runs. The other half did not. A feature with state, settings or a screen still had to be wired by hand through six layers: `agent.ts`, `desktop-service.ts`, a new Accord `schemaVersion`, a Main IPC handler, a preload method and a Pergola page. `ask` shows the cost: one small tool needed all six. Built-in features also reached the Harness through privileges that user Vines could not use, and lists of tool names were scattered through the code (turn changes, activity, transcript). The owner felt the codebase growing rigid and paused the memory and coding milestones until this was fixed.

[deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) states the target: no privileged core. Its plugins register services, events and UI through one host, and the UI renders generically from what plugins emit.

## Decision

### A Vine is an extension with a host half

A Vine is written with `defineVine` from `@wivyn/vine` and is a superset of a Pi Durable `Extension`:

```ts
export default defineVine(ctx => ({
  name: 'memory',                         // unique, lowercase; reserved names are the built-ins
  description: '…',
  // model half: exactly Pi Durable's extension parts
  tools: [tool({ …, effect: 'none' })],   // ToolRegistration plus Wivyn metadata
  sections, hooks, wraps, tasks,
  // host half
  methods: { search: method(Input, Output, async input => …) },
  api: { … },                             // what other Vines get from ctx.use('memory')
  async start() {}, async stop() {},
}));
```

- `ctx` gives `home`, the Vine's `directory`, a lazy `harness()` (available from `start` on), `use(name)` for another Vine's `api`, and `emit(event, payload)`.
- `methods` are RPC with zod input and output schemas. Trellis validates input before the handler runs and output before it leaves Heartwood. A handler signals an expected failure with `VineError(code)`; any other exception becomes `vine_failed` and its message stays in Heartwood.
- Tool metadata replaces name lists. `effect: 'none' | 'files' | 'unknown'` tells turn changes whether a tool can change files; `'unknown'` is the default, so a careless Vine is treated conservatively, never optimistically.

### Trellis is the only host

Trellis (`apps/heartwood/src/trellis/`) loads Vines, installs their extension parts into the one Pi Durable registry, opens the Harness, starts Vines, dispatches method calls, forwards events and hot-replaces user Vines (stop, uninstall, install, start). It has no feature logic.

Conversations, models and settings, the composer, pins, the transcript, activity, Tendril, Mien, ask, turn changes, Graft (file Skills), MCP and Web are built-in Vines in `apps/heartwood/src/vines/`. They use the same contract as the Vines in `~/.wivyn/extensions`; a built-in Vine has no interface a user Vine lacks. User Vines may not take a built-in name.

Conversations carry no explicit extension or tool list. Every conversation uses the host's selection, which is every installed Vine; Trellis reconfigures conversations when that set changes.

**Amendment, 2026-11-07 ([WIVYN-81](https://linear.app/yeman/issue/WIVYN-81)): one switch for every Vine.** The owner turns a Vine off or on in Settings → Vines, and Trellis keeps the choice in `~/.wivyn/vines.json`. A feature has no switch or environment variable of its own; `WIVYN_AUTO_TITLE` is gone, and auto titles are switched off as the title Vine.

- **Installed means running.** A Vine that is off is stopped and uninstalled, so it adds nothing to a request. Trellis keeps the stopped instance to describe it, and runs the factory or file again to turn the Vine on. The registry keeps install order, so a Vine turned on again takes its old place in the prompt.
- **Requires.** A Vine declares `requires: [names]` for the Vines it cannot work without. It is off while any of them is, starts after them and stops before them.
- **Optional cooperation.** A Vine that works better with another, but works without it, checks `ctx.has(name)`. The conversations Vine shows turn changes this way when the changes Vine runs.
- **Essential.** A built-in Vine marked `essential` has no switch: Trellis, conversations, models, tendril, pins and activity. A user Vine is never essential.
- **Conflicts.** Only running Vines are checked for a second provider of models or the environment, or a second task with one name. So a Vine that provides its own models can run while the built-in one is off.
- **No restart.** `trellis.switch` writes the file and rearranges the Vines. `trellis.changed` tells the window, which hides the Settings sections of a Vine that does not run but keeps its tool views for earlier turns.
- **Directories.** A built-in Vine's `ctx.directory` is `~/.wivyn/vines/<name>`, where it keeps its own data.

### One channel

Pergola calls `window.wivyn.call(vine, method, input)` and listens with `window.wivyn.on(listener)` for `{ vine, event, payload }`. Main checks the sender (the main frame of the one app window at the app URL), the envelope shape and the byte size, then forwards. It does not know feature schemas. Heartwood validates the input against the method's schema. The Electron renderer boundary is unchanged: sandbox, context isolation, CSP, no generic Node or filesystem access.

Features that need Electron (the directory picker, opening links) belong to a `desktop` Vine that Main implements on the same channel, so Pergola does not care which process answers.

Main keeps no feature state. Admission is already idempotent by request ID in Heartwood, so the pending journal and the selection file in Main are removed. The renderer keeps an unsent draft and its request ID while the window is open, and the selected conversation is Heartwood state owned by the conversations Vine.

### Contracts live with the Vine

A built-in Vine's methods and events are declared once in Accord as `packages/accord/src/vines/<name>.ts` with `defineContract`. Heartwood implements a contract with `implement(contract, handlers)`; Pergola calls it through `vineClient(contract)`, which validates replies with the same schemas. Adding a method means editing the contract, the Vine and the screen that uses it — never Main, preload or the worker service.

A user Vine declares its own zod schemas. Pergola cannot run user code (the CSP allows only bundled scripts), so a user Vine gets generic presentation: its tool items render by content kind, its settings render from their schema, and its method results show as text.

### Pergola registers views per Vine

Pergola has a Vine registry (`apps/pergola/src/vines/`). A built-in Vine's UI registers tool views (the ask card is one), settings sections and pages. Anything unregistered falls back to the generic rendering. The shell builds the sidebar pages and the Settings sections from the registry instead of from hard-coded lists.

### Data

The existing data directory is kept. Documents written by deleted features stay in SQLite unread. No migration tool is written for the v1 memory store, which WIVYN-75 deleted.

## Consequences

- New capabilities, starting with memory (M5) and the coding loop (M6), are Vines from day one. A feature that needs a change to Trellis, Main or preload is a signal to improve Trellis, not a reason to add a special case.
- The fixed `DesktopBridge` and the per-feature `schemaVersion`s 2–19 are replaced by one versioned call and event envelope. Old renderer builds cannot talk to a new Heartwood; both ship together.
- Main can no longer reject a malformed feature payload before it crosses the worker port. Heartwood rejects it instead, and the bytes stay bounded by Main's envelope check.
- A crash between pressing Send and Heartwood's admission commit can lose that one message after a restart; the window keeps it while it stays open. The Main journal's extra guarantee for this narrow case is not worth a bespoke subsystem.
- User Vines run with the owner's permissions, as before (ADR-0014). Their method results reach the renderer only as validated JSON shown as text.
- Review when a Vine needs to ship its own renderer code; that needs a separate decision about loading untrusted UI.
