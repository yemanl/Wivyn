import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineVine, section } from '@wivyn/vine';

/** Every folder here is a Vine a new home starts with, copied once into `~/.wivyn/extensions`. */
const SEEDS = new URL('../../../seeds/', import.meta.url);
/** The authoring guide, read by Wivyn when it writes a Vine. */
const GUIDE = fileURLToPath(new URL('../../../../../docs/VINES.md', import.meta.url));

const guidance = (root: string) => `Vines extend you and Wivyn itself; they live in ${root}. A Vine is a .ts or .js file there, or a folder with index.ts.
Import everything from '@wivyn/vine': defineVine, defineTool, section, hook, Type (tool parameters), z (method schemas), method, VineError and promptFile (a file cut to a limit, for a section). The default export is defineVine({ ... }), or defineVine(ctx => ({ ... })) where ctx is { home, directory, harness(), use(name), has(name), emit(event, payload), tool(name), tools() }.
A Vine has name (lowercase letters, digits and dashes, unique), description, requires (names of Vines it cannot work without), tools, sections, hooks, wraps, methods, api, start(), ready() (once every Vine runs; put work that needs other Vines here) and stop(). The owner can switch any Vine off in Settings → Vines or ~/.wivyn/vines.json; a Vine that only works better with another checks ctx.has(name) instead of requiring it. Give every tool an effect: 'none' if it never changes files, 'files' if it writes only through the environment it is given, otherwise 'unknown' (the default); turn changes rely on it.
Saving a file replaces that Vine while you run; a version that fails to load leaves the old one running and shows the failure in Settings → Vines. Deleting it unloads it. Skills are plain instructions; Vines add tools, hooks and methods. ${root}/pele and ${root}/web are working Vines to learn from; the full guide with examples is ${GUIDE}.`;

async function writeOnce(path: string, content: string) {
  await writeFile(path, content, { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
}

/** Burgeon: how to grow new Vines. A new home is seeded with the Vines in `seeds/`; existing files are never overwritten. */
export default defineVine(async ({ home }) => {
  const root = join(home, 'extensions');
  for (const seed of await readdir(SEEDS, { withFileTypes: true })) {
    if (!seed.isDirectory()) continue;
    await mkdir(join(root, seed.name), { recursive: true, mode: 0o700 });
    await writeOnce(join(root, seed.name, 'index.ts'), await readFile(new URL(`${seed.name}/index.ts`, SEEDS), 'utf8'));
  }
  return {
    name: 'burgeon',
    description: 'How Wivyn writes its own Vines.',
    sections: [section('vines', () => guidance(root), { tag: false })],
  };
});
