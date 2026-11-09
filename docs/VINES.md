# Writing a Vine

> **Outdated.** [ADR-0019](DECISIONS/0019-native-core.md) removes the plugin platform: no user Vines, no `~/.wivyn/extensions`, no switches. This guide is deleted with the plugin layer.

A Vine is how Wivyn grows: every feature, built in or written by you or by Wivyn, is one ([ADR-0017](DECISIONS/0017-trellis.md)). A Vine you write has the same shape and the same powers as a built-in one. This guide shows how to write one, from the smallest to one that serves methods and events.

## Where it lives

Put a `.ts`, `.js` or `.mjs` file in `~/.wivyn/extensions`, or a folder with `index.ts` (otherwise `index.js`). Heartwood checks the folder every 750 ms:

- **Saving** a changed file replaces the running Vine: Trellis loads the new version, stops the old one and starts the new one.
- **A broken version** (a syntax error, no default export, a factory that throws, a name another Vine already has) leaves the last good version running. A version whose `start` throws is unloaded. Settings → Vines shows either failure, and an unchanged broken file is not retried.
- **Deleting** the file unloads the Vine. Its tools disappear from the next model request.

Node strips the TypeScript types before loading, so only erasable syntax works (no `enum`, no parameter properties). Relative imports resolve from the Vine's folder; only the entry file is watched, so after changing an imported file, touch the entry.

## The smallest Vine

```typescript
import { defineVine, section } from '@wivyn/vine';

export default defineVine({
  name: 'tea',
  description: 'Reminds Wivyn the owner drinks tea.',
  sections: [section('tea', () => 'The owner prefers tea to coffee.')],
});
```

`name` is lowercase letters, digits and dashes, starting with a letter, at most 40 characters, and unique among all Vines. A section is a piece of the system prompt in every conversation. It renders before each request and receives the conversation's `agent` (with its project directory, `agent.cwd`) and `env`; returning `undefined` leaves it out. To put a file in the prompt, `promptFile(path, limit)` reads it, cuts it at `limit` characters and names the file for the rest: `section('notes', () => promptFile(join(home, 'NOTES.md'), 4_000))`.

Everything comes from `@wivyn/vine`: `defineVine`, `defineTool`, `section`, `hook`, `defineDoc` and `defineDocFamily` (Pi Durable), `BACKGROUND_CONTEXT` (Chord), `Type` for tool parameters (Pi AI), `z` for method schemas (zod), `method`, `VineError` and `promptFile`. Trellis resolves this import to the same module the built-in Vines use. Other packages Heartwood ships (for example `pele`) can be imported too.

## A tool

```typescript
import { defineTool, defineVine, Type } from '@wivyn/vine';

export default defineVine({
  name: 'dice',
  description: 'Rolls dice.',
  tools: [{
    ...defineTool({
      name: 'dice_roll',
      description: 'Roll a die with the given number of sides.',
      parameters: Type.Object({ sides: Type.Integer({ minimum: 2, maximum: 100 }) }),
      replay: 'safe',
      async execute({ sides }) {
        return { output: [{ type: 'text', text: String(1 + Math.floor(Math.random() * sides)) }] };
      },
    }),
    effect: 'none',
  }],
});
```

Give every tool an `effect`. Turn changes rely on it:

| `effect` | Means | What turn changes does |
| --- | --- | --- |
| `none` | It never changes files | Nothing |
| `files` | It writes only through the environment it is given | Observes the writes |
| `unknown` (the default) | Anything | Outside a Git project, marks the turn's changes incomplete |

A tool may also say how its output reads: `content: 'terminal'`, `content: 'file'`, or `content: 'search'` for a search whose output lists what it found, one per line, with the `pattern` argument it looked for and `details.matches` for the count. Otherwise the transcript shows it as JSON or text. A tool whose call waits for the owner's answer sets `waitsOnOwner: true`, so work that runs on its own, such as a subagent, is not given it. `replay` tells Pi Durable whether a recovered turn may run the call again (`'safe'`) or not (`'unsafe'`).

## The context: state, methods and events

A function default export receives the Vine context and returns the Vine. Keep state in the closure.

```typescript
import { defineTool, defineVine, method, Type, z } from '@wivyn/vine';

export default defineVine(ctx => {
  const notes: string[] = [];
  return {
    name: 'notes',
    description: 'Keeps notes while Wivyn runs.',
    tools: [{
      ...defineTool({
        name: 'note_add', description: 'Save a note.', parameters: Type.Object({ text: Type.String() }), replay: 'safe',
        async execute({ text }) {
          notes.push(text);
          ctx.emit('added', { count: notes.length });
          return { output: [{ type: 'text', text: `Saved ${notes.length} note.` }] };
        },
      }),
      effect: 'none',
    }],
    methods: { count: method(z.strictObject({}), z.number(), async () => notes.length) },
  };
});
```

The context gives:

- `home`: the Wivyn home, `~/.wivyn` by default.
- `directory`: your Vine's own folder, or `~/.wivyn/extensions` for a single-file Vine. A built-in Vine's is `~/.wivyn/vines/<name>`, known once its factory has returned; the Vine creates it when it needs it.
- `harness()`: the open Pi Durable Harness, from `start` on.
- `use(name)`: another Vine's `api`, typed by its name (below), from `start` on and in methods, tools and hooks. It throws `vine_off` when that Vine is switched off. In `start` the other Vine may not have started yet; in `ready` it has.
- `has(name)`: whether another Vine is running. A Vine that works better with another, but works without it, checks this instead of requiring it.
- `emit(event, payload)`: sends `{ vine, event, payload }` to the window.
- `tool(name)`: any installed tool with its metadata, whichever Vine registers it.
- `tools()`: every installed tool with its metadata, in install order, for a Vine that picks tools by what they do (the plan Vine hides every tool whose effect is not `none`).
- `contributions(point)`: what every running Vine contributes to a point you own (below), in install order, read anew on each call.

`methods` can be called through the window's one channel, `window.wivyn.call('notes', 'count', {})`, and Trellis checks the input and output against their schemas. A method that takes `{}` can be run from Settings → Vines. Throw `new VineError('some_code')` to answer with a code.

`api` is what other Vines get from `use(name)`. `start()` runs after the Harness opens; `ready()` runs once every Vine that runs has started (at open after the last `start`, or right after its own `start` when it is turned on later), so work that needs other Vines running, such as Vesper's review at start or the conversations Vine resuming saved runs, never depends on the install order; `stop()` runs when the Vine is replaced, deleted, switched off or Heartwood closes, and should release what the factory and `start` acquired. A Vine that registers itself with another Vine's `api` unregisters in `stop`. `retire()` runs before `stop()` only when a running Vine goes off while Heartwood stays open (switched off, a required Vine went off, or a new version replaces it), never at shutdown: a Vine that changed something in conversations that would act without it, such as their agent, undoes it there. The plan Vine gives a planning conversation its tools back.

A Vine adds to another Vine's work through a point, and neither imports the other. The Vine that owns the point reads `ctx.contributions(point)` when it needs them; a Vine contributes with `contributes: { [point]: value }`. Whichever starts first, and whether one is switched off and on again, the reader sees exactly the running contributors. The conversations Vine owns `conversations.input`: a function `({ conversationId, message, cwd }) => parts` that adds text or image parts after an owner's message before the model reads it, once per message. Tendril attaches the files a message mentions this way; the transcript, the title and memory keep the message as typed.

```typescript
import { defineVine } from '@wivyn/vine';

export default defineVine({
  name: 'today',
  contributes: { 'conversations.input': async () => [{ type: 'text', text: `Today is ${new Date().toDateString()}.` }] },
});
```

Apis and points are typed by name. The Vine that offers an api or owns a point declares its type beside its code, and `use`, `contributions` and `contributes` take the type from the name alone, so a built-in Vine imports no other Vine's code and cannot pair a name with the wrong type:

```typescript
declare module '@wivyn/vine' {
  interface VineApis { hiraeth: HiraethApi }
  interface ContributionPoints { 'conversations.input': InputContribution }
}
```

A name declared nowhere, such as another user Vine's api, reads as `unknown`.

Three built-in apis are made for other Vines:

- `use('models').complete({ system, input, maxTokens, timeoutMs, signal })` makes one request to the default model and resolves to the reply's text, or to `undefined` while no model is configured. A request that fails or stops early throws; it is not retried. Put untrusted text inside JSON in `input` and say so in `system`. The title and vesper Vines call models this way.
- `use('graft')` gives `list()`, `read(name)` and `draft({ name, description, instructions, origin })`, which writes a valid Skill marked with your Vine as its `origin`, and refuses to replace a Skill of any other origin, the owner's included. Vesper drafts its Skills this way. Check `ctx.has('graft')` first: the owner may switch Graft off.
- `use('hiraeth')` gives `paths(cwd)`, `search(query)`, `read(file)` and `notes(days)` for memory files, `limits` (of `USER.md` and each `MEMORY.md`) and `today()` (the day as the notes name it), `replace(file, text)` for a curated file (whole, atomic, within its limit), `note(lines, title?)` (a section added to today's note, headed with the time) and `log(title, lines, at?)` (a section added to `VESPER.md`, written once for a given `at`). It refuses paths that are not memory files. A Vine that writes memory declares `requires: ['hiraeth']`.

## State in a conversation

State that belongs to one conversation goes in a Pi Durable document of that conversation, not in the closure: it is saved with the conversation's turns, survives a restart, and follows a fork. The todo Vine keeps Wivyn's task list this way:

```typescript
import { BACKGROUND_CONTEXT, defineDoc, defineTool, defineVine, method, Type, z } from '@wivyn/vine';

const Steps = defineDoc<{ steps: string[] }>({
  kind: 'notes.steps', version: 1, scope: 'conversation',
  history: 'rewindable', fork: 'asOf', // a fork at an earlier turn starts with the steps as they were then
  initial: () => ({ steps: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export default defineVine(ctx => ({
  name: 'steps',
  tools: [{
    ...defineTool({
      name: 'steps_write', description: 'Replace the steps.', parameters: Type.Object({ steps: Type.Array(Type.String()) }), replay: 'safe',
      async execute({ steps }, api, context) {
        await api.commit(async tx => { (await tx.doc(Steps, api.conversationId)).steps = steps; }, context);
        return { output: [{ type: 'text', text: `${steps.length} steps.` }] };
      },
    }),
    effect: 'none',
  }],
  methods: {
    read: method(z.strictObject({ conversationId: z.uuid() }), z.array(z.string()), async ({ conversationId }) => {
      const conversation = await ctx.use('conversations').resolve(conversationId);
      return (await ctx.harness().snapshot(Steps, conversation.id, BACKGROUND_CONTEXT))?.steps ?? [];
    }),
  },
}));
```

A tool writes through `api.commit` with the call's context; anything else (a method, a timer, `start`) reads and writes with `BACKGROUND_CONTEXT`. A document that does not exist yet reads as `undefined`, so treat that as its initial value. The window names conversations by their public ID: `use('conversations').resolve(id)` gives the Pi Durable conversation, and `idOf(native)` goes back; `rootOf(native)` goes back to the owner's conversation, a subagent's parent for a child. Give `kind` your Vine's name as a prefix, and raise `version` (with a `migrate`) when the shape changes.

## Switching a Vine off

Every Vine has a switch in Settings → Vines. The switches are kept in `~/.wivyn/vines.json` as `{ "off": ["title"] }`, and editing that file by hand works too. A change takes effect at once, without a restart:

- **Off**: Trellis stops the Vine and takes its tools, prompt sections and hooks out of the next model request. Its methods answer `vine_off`.
- **On**: Trellis makes a fresh instance (it runs the factory again), installs it in its old place in the prompt and starts it.

Two fields shape the switch:

- `requires: ['hiraeth']`: the Vines this one cannot work without. While any of them is off or missing, this one is off too, and Settings says what it waits for. It starts after them and stops before them.
- `essential: true`: the window cannot work without it, so it has no switch. Only built-in Vines can be essential (conversations, models, tendril, pins, activity and Trellis itself); a Vine you add can always be switched off.

## Hooks and wraps

A Vine may add Pi Durable `hooks` (for example before each model request) and `wraps`. A wrap can target a tool by name, or every tool with one effect: `{ effect: 'files', wrap: tool => tool }`. Trellis applies an effect wrap to matching tools as they come and go. The built-in changes Vine observes file writes this way.

## A built-in Vine

A Vine that ships with Wivyn and has a part in the window is the same Vine in three places, and touches nothing else:

| Where | What |
| --- | --- |
| `packages/accord/src/vines/<name>.ts` | Its contract: methods and events with `defineContract`, exported from `vines/index.ts` |
| `apps/heartwood/src/vines/<name>/` | The Vine: `methods: serve(contract, handlers)`, emits with `ctx.emit`, listed in `builtInVines` |
| `apps/pergola/src/vines/<name>/` | Its part in the window: `client.ts` with `vineClient(contract)`, events through `listen(contract, event, listener)`, its views, sections, pages, composer parts, suggestions, message actions and panels, listed in `registry.ts` |

Heartwood's tests open Heartwood through `fixtures/heartwood.ts`, which already has a client for every contract Accord exports (`heartwood.<name>.<method>(...)`). To see its part in the browser preview, add its stand-in as `apps/pergola/preview/vines/<name>.ts`, default-exporting `implement(contract, handlers)` with sample data; the preview finds it by name, and what stand-ins share is in `preview/state.ts`.

## Learning from working Vines

A new home is seeded with two Vines in `~/.wivyn/extensions`: `pele` (Mermaid guidance and the `diagram_check` tool) and `web` (`web_fetch` and `web_search`). Their sources are in [apps/heartwood/seeds](../apps/heartwood/seeds). The built-in Vines in [apps/heartwood/src/vines](../apps/heartwood/src/vines) use the same `@wivyn/vine` types. Settings → Vines lists every Vine with its tools, prompt sections, hooks, methods and status.

## Asking Wivyn to write one

Wivyn reads this guide when it writes a Vine (the burgeon Vine points it here). Describe what you want, for example "a Vine that adds a tool to convert units", and Wivyn writes the file with its own tools. Check the result in Settings → Vines.
