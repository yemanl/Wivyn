import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { section } from '@earendil-works/pi-durable';
import { defineVine } from '../../trellis/vine.js';
import { PELE, WEB } from './seeds.js';

const SEEDS = { pele: PELE, web: WEB };

const guidance = (root: string) => `Vines extend you and Wivyn itself; they live in ${root}. A Vine is a .ts/.js file, or a folder with index.ts or index.js. Its default export is a Vine object, or a function that receives { home, directory, harness(), use(name), emit(event, payload), tool(name) } and returns one (it may be async).
A Vine is a Pi Durable extension plus a host half: { name, description, tools, sections, hooks, wraps, tasks, methods, api, start(), stop() }. name is lowercase letters, digits and dashes, and must not repeat another Vine's. Build tools with defineTool, sections with section and hooks with hook from '@earendil-works/pi-durable', parameters with Type from '@earendil-works/pi-ai', schemas with z from 'zod'.
Give every tool an effect: 'none' if it never changes files, 'files' if it writes only through the environment it is given, otherwise 'unknown' (the default). Turn changes rely on it.
methods are { name: { input, output, handle } } with zod schemas; use(name) returns another Vine's api; harness() is the open Pi Durable Harness from start() on; stop() releases what the Vine acquired.
Saving a file replaces that Vine while you run: Trellis stops the old one and starts the new one; deleting it unloads it. Running work finishes on the version it started with. Skills are plain instructions; Vines add tools, hooks and methods. Use your computer tools to write and fix both.`;

async function writeOnce(path: string, content: string) {
  await writeFile(path, content, { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
}

/** Burgeon: how to grow new Vines. A new home is seeded with Pele and Web; existing files are never overwritten. */
export default defineVine(async ({ home }) => {
  const root = join(home, 'extensions');
  for (const [name, source] of Object.entries(SEEDS)) {
    await mkdir(join(root, name), { recursive: true, mode: 0o700 });
    await writeOnce(join(root, name, 'index.ts'), source);
  }
  return {
    name: 'burgeon',
    description: 'How Wivyn writes its own Vines.',
    sections: [section('vines', () => guidance(root), { tag: false })],
  };
});
