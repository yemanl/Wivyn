import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, matchesGlob, resolve } from 'node:path';
import { promisify } from 'node:util';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';

const run = promisify(execFile);

export const SEARCH_LIMITS = { files: 50_000, results: 200, line: 300, fileBytes: 1_000_000 } as const;
/** Folders a walk outside Git never enters. */
const SKIP = new Set(['.git', 'node_modules']);

/**
 * The files under `root`, relative and sorted. In a Git work tree they are Git's: tracked and untracked, without the
 * ignored. Elsewhere, every file, skipping `.git` and `node_modules`.
 */
export async function filesUnder(root: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const { stdout } = await run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, maxBuffer: 64 * 1024 * 1024, signal });
    return [...new Set(stdout.split('\0').filter(Boolean))].sort().slice(0, SEARCH_LIMITS.files);
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !(await stat(root).catch(() => undefined))) throw new Error(`no such directory: ${root}`);
  }
  const found: string[] = [];
  async function walk(folder: string) {
    signal?.throwIfAborted();
    for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      if (found.length >= SEARCH_LIMITS.files) return;
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !SKIP.has(entry.name)) await walk(path);
      else if (entry.isFile()) found.push(path);
    }
  }
  await walk('');
  return found.sort();
}

/** Whether `file` matches `pattern`: by its name when the pattern has no `/`, else by its whole relative path. */
export const matches = (file: string, pattern: string) => matchesGlob(pattern.includes('/') ? file : basename(file), pattern);

const more = (count: number, what: string) => count > 0 ? `\n…and ${count} more ${what}; narrow the search.` : '';

/** What a search found: the text Wivyn reads and how many matches there are in all, shown or not. */
export type SearchResult = { text: string; matches: number };

/** The files under `root` that match `pattern`. Files Git still lists but that are gone are left out. */
export async function findFiles(root: string, pattern: string, signal?: AbortSignal): Promise<SearchResult> {
  const matched = (await filesUnder(root, signal)).filter(file => matches(file, pattern));
  const shown: string[] = [];
  let gone = 0;
  for (const file of matched) {
    if (shown.length === SEARCH_LIMITS.results) break;
    if (await stat(join(root, file)).catch(() => undefined)) shown.push(file);
    else gone++;
  }
  if (!shown.length) return { text: `No files match ${pattern}.`, matches: 0 };
  const total = matched.length - gone;
  return { text: `${shown.join('\n')}${more(total - shown.length, 'files')}`, matches: total };
}

/** The lines of the files under `root` (those matching `glob`, if given) that match `pattern`, as `path:line: text`. */
export async function grepFiles(root: string, { pattern, glob, ignoreCase }: { pattern: string; glob?: string | undefined; ignoreCase?: boolean | undefined }, signal?: AbortSignal): Promise<SearchResult> {
  let regex: RegExp;
  try { regex = new RegExp(pattern, ignoreCase ? 'i' : ''); } catch { throw new Error(`not a valid regular expression: ${pattern}`); }
  const hits: string[] = [];
  let extra = 0;
  for (const file of await filesUnder(root, signal)) {
    if (glob && !matches(file, glob)) continue;
    signal?.throwIfAborted();
    const content = await readFile(join(root, file)).catch(() => undefined);
    if (!content || content.length > SEARCH_LIMITS.fileBytes || content.includes(0)) continue;
    content.toString('utf8').split('\n').forEach((line, index) => {
      if (!regex.test(line)) return;
      if (hits.length === SEARCH_LIMITS.results) { extra++; return; }
      const text = line.trim();
      hits.push(`${file}:${index + 1}: ${text.length > SEARCH_LIMITS.line ? `${text.slice(0, SEARCH_LIMITS.line)}…` : text}`);
    });
  }
  if (!hits.length) return { text: `No lines match ${pattern}.`, matches: 0 };
  return { text: `${hits.join('\n')}${more(extra, 'lines')}`, matches: hits.length + extra };
}

/** The folder a search starts in: `path` against the conversation's directory, or that directory itself. */
function rootOf(cwd: string | undefined, path: string | undefined) {
  if (cwd === undefined) throw new Error('this conversation has no environment to search');
  return resolve(cwd, path ?? '.');
}

const path = Type.Optional(Type.String({ maxLength: 4096, description: 'Folder to search, relative to the working directory or absolute. Default: the working directory.' }));

/** A search as a tool result: its text for Wivyn, and its count as details for the transcript. */
const result = ({ text, matches }: SearchResult) => ({ output: [{ type: 'text' as const, text }], details: { matches } });

/** `find` and `grep`: read-only search of the conversation's files, so Wivyn and an explore subagent need no shell to look around. */
export const searchTools: ModuleTool[] = [
  {
    ...defineTool({
      name: 'find',
      description: 'Find files by glob pattern. `*.ts` matches file names anywhere; a pattern with `/`, such as `src/**/*.test.ts`, matches the path '
        + 'relative to the folder. In a Git project it follows .gitignore. Returns up to 200 paths.',
      parameters: Type.Object({ pattern: Type.String({ minLength: 1, maxLength: 500, description: 'Glob pattern' }), path }),
      replay: 'safe',
      async execute({ pattern, path }, api, context) {
        return result(await findFiles(rootOf(api.env?.cwd, path), pattern, context.abortSignal));
      },
    }),
    effect: 'none',
    content: 'search',
  },
  {
    ...defineTool({
      name: 'grep',
      description: 'Search file contents for a JavaScript regular expression, line by line. Returns up to 200 matches as `path:line: text`. '
        + 'In a Git project it follows .gitignore; binary files and files over 1 MB are skipped.',
      parameters: Type.Object({
        pattern: Type.String({ minLength: 1, maxLength: 500, description: 'Regular expression' }),
        path,
        glob: Type.Optional(Type.String({ maxLength: 500, description: 'Only files matching this glob, as in find' })),
        ignoreCase: Type.Optional(Type.Boolean()),
      }),
      replay: 'safe',
      async execute({ pattern, path, glob, ignoreCase }, api, context) {
        return result(await grepFiles(rootOf(api.env?.cwd, path), { pattern, glob, ignoreCase }, context.abortSignal));
      },
    }),
    effect: 'none',
    content: 'search',
  },
];
