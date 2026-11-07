import { access, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import type { Vine, VineFactory } from '@wivyn/vine';

/** One entry of `~/.wivyn/extensions`: a `.ts`/`.js`/`.mjs` file, or a folder with `index.ts` or `index.js`. */
export type UserVineSource = { readonly key: string; readonly path: string; readonly directory: string; readonly digest: string; readonly source: string };

/** The entries in name order. An entry whose module cannot be read is returned with an empty source and fails on import. */
export async function scanUserVines(root: string): Promise<UserVineSource[]> {
  const sources: UserVineSource[] = [];
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !/\.(ts|js|mjs)$/.test(entry.name)) continue;
    const directory = entry.isDirectory() ? join(root, entry.name) : root;
    const path = entry.isDirectory() ? await folderEntry(directory) : join(root, entry.name);
    const source = await readFile(path, 'utf8').catch(() => '');
    sources.push({ key: entry.name, path, directory, source, digest: createHash('sha256').update(path).update(source).digest('hex') });
  }
  return sources;
}

async function folderEntry(directory: string) {
  const typescript = join(directory, 'index.ts');
  try { await access(typescript); return typescript; } catch { return join(directory, 'index.js'); }
}

/**
 * Import a fresh copy of the module, so an edited file replaces the running one. Relative imports resolve from the
 * file; bare imports resolve from Heartwood, so a Vine can use the packages Heartwood ships.
 */
export async function importUserVine({ path, source, digest }: UserVineSource): Promise<Vine | VineFactory> {
  if (!source) throw new Error('unreadable_vine');
  const stripped = path.endsWith('.ts') ? stripTypeScriptTypes(source) : source;
  const code = stripped.replace(/((?:from\s*|import\s*\(|import\s*)['"])([^'"]+)(['"])/g, (_match, prefix: string, target: string, suffix: string) => {
    const url = target.startsWith('.') ? pathToFileURL(resolve(dirname(path), target)).href : import.meta.resolve(target);
    return `${prefix}${url}${suffix}`;
  });
  const module: { default?: unknown } = await import(`data:text/javascript;base64,${Buffer.from(`${code}\n//# sourceURL=${path}?${digest}`).toString('base64')}`);
  if (typeof module.default !== 'function' && (typeof module.default !== 'object' || module.default === null)) throw new Error('missing_default_export');
  return module.default as Vine | VineFactory;
}
