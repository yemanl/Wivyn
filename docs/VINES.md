# Writing a Vine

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

`name` is lowercase letters, digits and dashes, starting with a letter, at most 40 characters, and unique among all Vines. A section is a piece of the system prompt in every conversation.

Everything comes from `@wivyn/vine`: `defineVine`, `defineTool`, `section` and `hook` (Pi Durable), `Type` for tool parameters (Pi AI), `z` for method schemas (zod), `method` and `VineError`. Trellis resolves this import to the same module the built-in Vines use. Other packages Heartwood ships (for example `pele`) can be imported too.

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

A tool may also say how its output reads: `content: 'terminal'` or `content: 'file'`. Otherwise the transcript shows it as JSON or text. `replay` tells Pi Durable whether a recovered turn may run the call again (`'safe'`) or not (`'unsafe'`).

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

- `home`: the Wivyn home, `~/.wivyn` by default. `directory`: this Vine's own file or folder.
- `harness()`: the open Pi Durable Harness, from `start` on.
- `use(name)`: another Vine's `api`, from `start` on and in methods, tools and hooks.
- `emit(event, payload)`: sends `{ vine, event, payload }` to the window.
- `tool(name)`: any installed tool with its metadata, whichever Vine registers it.

`methods` can be called through the window's one channel, `window.wivyn.call('notes', 'count', {})`, and Trellis checks the input and output against their schemas. A method that takes `{}` can be run from Settings → Vines. Throw `new VineError('some_code')` to answer with a code.

`api` is what other Vines get from `use(name)`. `start()` runs after the Harness opens; `stop()` runs when the Vine is replaced, deleted or Heartwood closes, and should release what `start` acquired.

## Hooks and wraps

A Vine may add Pi Durable `hooks` (for example before each model request) and `wraps`. A wrap can target a tool by name, or every tool with one effect: `{ effect: 'files', wrap: tool => tool }`. Trellis applies an effect wrap to matching tools as they come and go. The built-in changes Vine observes file writes this way.

## Learning from working Vines

A new home is seeded with two Vines in `~/.wivyn/extensions`: `pele` (Mermaid guidance and the `diagram_check` tool) and `web` (`web_fetch` and `web_search`). Their sources are in [apps/heartwood/seeds](../apps/heartwood/seeds). The built-in Vines in [apps/heartwood/src/vines](../apps/heartwood/src/vines) use the same `@wivyn/vine` types. Settings → Vines lists every Vine with its tools, prompt sections, hooks, methods and status.

## Asking Wivyn to write one

Wivyn reads this guide when it writes a Vine (the burgeon Vine points it here). Describe what you want, for example "a Vine that adds a tool to convert units", and Wivyn writes the file with its own tools. Check the result in Settings → Vines.
