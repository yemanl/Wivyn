import { execFile } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, matchesGlob, resolve } from 'node:path';
import { promisify } from 'node:util';
import { defineTool, Type, type ModuleTool } from '../../runtime/module.js';

const run = promisify(execFile);

export const SEARCH_LIMITS = { files: 50_000, results: 200, line: 300, fileBytes: 1_000_000, maxContextLines: 10 } as const;
/** Folders a walk outside Git never enters. */
const SKIP = new Set(['.git', 'node_modules']);

/** Candidates checked once when discovering `rg` (ripgrep). */
const RG_CANDIDATES = ['rg', '/opt/homebrew/bin/rg', '/usr/local/bin/rg'] as const;
let resolvedRg: Promise<string | null> | undefined;

/** Returns the path to `rg` if installed and runnable, or `null` to fall back to pure Node. */
export function findRipgrep(): Promise<string | null> {
  if (!resolvedRg) {
    resolvedRg = (async () => {
      for (const bin of RG_CANDIDATES) {
        try {
          await run(bin, ['--version'], { timeout: 2000 });
          return bin;
        } catch { /* try next candidate */ }
      }
      return null;
    })();
  }
  return resolvedRg;
}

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

export type GrepOptions = {
  pattern: string;
  glob?: string | undefined;
  ignoreCase?: boolean | undefined;
  contextLines?: number | undefined;
  filesOnly?: boolean | undefined;
  /** Force or bypass ripgrep (default: auto-detect). Exposed for deterministic testing of both backends. */
  useRipgrep?: boolean | undefined;
};

const clipLine = (line: string) => {
  const text = line.trim();
  return text.length > SEARCH_LIMITS.line ? `${text.slice(0, SEARCH_LIMITS.line)}…` : text;
};

/** Normalize a search glob for ripgrep: a pattern with `/` is anchored to the search root, matching `matches()`. */
function rgGlob(glob: string): string {
  return glob.includes('/') && !glob.startsWith('/') && !glob.startsWith('!') ? `/${glob}` : glob;
}

const stripDotSlash = (path: string) => path.startsWith('./') ? path.slice(2) : path;

type RgEvent =
  | { type: 'match' | 'context'; data: { path: { text: string }; line_number: number; lines: { text?: string } } }
  | { type: string; data?: unknown };

async function grepWithRipgrep(
  rgBin: string,
  root: string,
  { pattern, glob, ignoreCase, contextLines, filesOnly }: Required<Pick<GrepOptions, 'pattern'>> & GrepOptions,
  signal?: AbortSignal,
): Promise<SearchResult | null> {
  const ctx = Math.max(0, Math.min(SEARCH_LIMITS.maxContextLines, Math.trunc(contextLines ?? 0)));
  const args = [
    filesOnly ? '--files-with-matches' : '--json',
    '--hidden',
    '--glob', '!.git',
    '--glob', '!node_modules',
    '--max-filesize', String(SEARCH_LIMITS.fileBytes),
    '--sort', 'path',
  ];
  if (ignoreCase) args.push('--ignore-case');
  if (!filesOnly && ctx > 0) args.push('-C', String(ctx));
  if (glob) args.push('--glob', rgGlob(glob));
  args.push('-e', pattern, '.');

  let stdout = '';
  try {
    ({ stdout } = await run(rgBin, args, { cwd: root, maxBuffer: 64 * 1024 * 1024, signal }));
  } catch (error) {
    signal?.throwIfAborted();
    const err = error as { code?: string | number; stdout?: string };
    // ripgrep exit code 1 means "no matches found".
    if (err.code === 1) {
      return { text: filesOnly ? `No files match ${pattern}.` : `No lines match ${pattern}.`, matches: 0 };
    }
    // Exit code 2 (e.g. JS-only regex feature like lookahead) or spawn issue: let pure-Node fallback handle it.
    return null;
  }

  if (filesOnly) {
    const files = [...new Set(stdout.split('\n').map(line => stripDotSlash(line.trim())).filter(Boolean))].sort();
    if (!files.length) return { text: `No files match ${pattern}.`, matches: 0 };
    const shown = files.slice(0, SEARCH_LIMITS.results);
    return { text: `${shown.join('\n')}${more(files.length - shown.length, 'files')}`, matches: files.length };
  }

  const lines: string[] = [];
  let matchCount = 0;
  let extra = 0;
  let lastFile = '';
  let lastLine = 0;

  for (const raw of stdout.split('\n')) {
    if (!raw) continue;
    let event: RgEvent;
    try { event = JSON.parse(raw) as RgEvent; } catch { continue; }
    if (event.type !== 'match' && event.type !== 'context') continue;
    const data = (event as Extract<RgEvent, { type: 'match' | 'context' }>).data;
    const file = stripDotSlash(data.path.text);
    const lineNum = data.line_number;
    const text = clipLine((data.lines.text ?? '').replace(/\r?\n$/, ''));
    if (event.type === 'match') {
      if (matchCount >= SEARCH_LIMITS.results) { extra++; continue; }
      matchCount++;
      if (ctx > 0 && file === lastFile && lastLine > 0 && lineNum > lastLine + 1) lines.push('--');
      lines.push(`${file}:${lineNum}: ${text}`);
      lastFile = file;
      lastLine = lineNum;
    } else if (matchCount < SEARCH_LIMITS.results) {
      if (ctx > 0 && file === lastFile && lastLine > 0 && lineNum > lastLine + 1) lines.push('--');
      lines.push(`${file}:${lineNum}- ${text}`);
      lastFile = file;
      lastLine = lineNum;
    }
  }

  if (matchCount === 0) return { text: `No lines match ${pattern}.`, matches: 0 };
  return { text: `${lines.join('\n')}${more(extra, 'lines')}`, matches: matchCount + extra };
}

async function grepWithNode(
  root: string,
  regex: RegExp,
  { pattern, glob, contextLines, filesOnly }: GrepOptions,
  signal?: AbortSignal,
): Promise<SearchResult> {
  const ctx = Math.max(0, Math.min(SEARCH_LIMITS.maxContextLines, Math.trunc(contextLines ?? 0)));
  if (filesOnly) {
    const matchedFiles: string[] = [];
    for (const file of await filesUnder(root, signal)) {
      if (glob && !matches(file, glob)) continue;
      signal?.throwIfAborted();
      const content = await readFile(join(root, file)).catch(() => undefined);
      if (!content || content.length > SEARCH_LIMITS.fileBytes || content.includes(0)) continue;
      const fileLines = content.toString('utf8').split('\n');
      if (fileLines.some(line => regex.test(line))) matchedFiles.push(file);
    }
    if (!matchedFiles.length) return { text: `No files match ${pattern}.`, matches: 0 };
    const shown = matchedFiles.slice(0, SEARCH_LIMITS.results);
    return { text: `${shown.join('\n')}${more(matchedFiles.length - shown.length, 'files')}`, matches: matchedFiles.length };
  }

  const hits: string[] = [];
  let matchCount = 0;
  let extra = 0;
  for (const file of await filesUnder(root, signal)) {
    if (glob && !matches(file, glob)) continue;
    signal?.throwIfAborted();
    const content = await readFile(join(root, file)).catch(() => undefined);
    if (!content || content.length > SEARCH_LIMITS.fileBytes || content.includes(0)) continue;
    const rawText = content.toString('utf8');
    const fileLines = (rawText.endsWith('\n') ? rawText.slice(0, -1) : rawText).split('\n');
    const matchedIndices: number[] = [];
    for (let index = 0; index < fileLines.length; index++) {
      if (regex.test(fileLines[index]!)) matchedIndices.push(index);
    }
    if (!matchedIndices.length) continue;

    if (ctx === 0) {
      for (const index of matchedIndices) {
        if (matchCount >= SEARCH_LIMITS.results) { extra++; continue; }
        matchCount++;
        hits.push(`${file}:${index + 1}: ${clipLine(fileLines[index]!)}`);
      }
      continue;
    }

    const includedIndices: number[] = [];
    for (const index of matchedIndices) {
      if (matchCount >= SEARCH_LIMITS.results) { extra++; continue; }
      matchCount++;
      includedIndices.push(index);
    }
    if (!includedIndices.length) continue;

    const matchSet = new Set(includedIndices);
    const ranges: Array<[number, number]> = [];
    for (const index of includedIndices) {
      const start = Math.max(0, index - ctx);
      const end = Math.min(fileLines.length - 1, index + ctx);
      const prev = ranges.at(-1);
      if (prev && start <= prev[1] + 1) prev[1] = Math.max(prev[1], end);
      else ranges.push([start, end]);
    }

    for (let r = 0; r < ranges.length; r++) {
      if (r > 0) hits.push('--');
      const [start, end] = ranges[r]!;
      for (let idx = start; idx <= end; idx++) {
        const sep = matchSet.has(idx) ? ':' : '-';
        hits.push(`${file}:${idx + 1}${sep} ${clipLine(fileLines[idx]!)}`);
      }
    }
  }
  if (matchCount === 0) return { text: `No lines match ${pattern}.`, matches: 0 };
  return { text: `${hits.join('\n')}${more(extra, 'lines')}`, matches: matchCount + extra };
}

/** The lines of the files under `root` (those matching `glob`, if given) that match `pattern`, as `path:line: text`. */
export async function grepFiles(root: string, options: GrepOptions, signal?: AbortSignal): Promise<SearchResult> {
  let regex: RegExp;
  try { regex = new RegExp(options.pattern, options.ignoreCase ? 'i' : ''); } catch { throw new Error(`not a valid regular expression: ${options.pattern}`); }
  if (!(await stat(root).catch(() => undefined))?.isDirectory()) throw new Error(`no such directory: ${root}`);

  if (options.useRipgrep !== false) {
    const rgBin = await findRipgrep();
    if (rgBin) {
      const fast = await grepWithRipgrep(rgBin, root, options, signal);
      if (fast !== null) return fast;
    }
  }
  return grepWithNode(root, regex, options, signal);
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
      description: 'Search file contents for a regular expression (powered by ripgrep when available). Returns up to 200 matches as `path:line: text` '
        + '(with `path:line- text` for context lines when `contextLines` is set), or only matching file paths when `filesOnly` is true. '
        + 'In a Git project it follows .gitignore; binary files and files over 1 MB are skipped.',
      parameters: Type.Object({
        pattern: Type.String({ minLength: 1, maxLength: 500, description: 'Regular expression' }),
        path,
        glob: Type.Optional(Type.String({ maxLength: 500, description: 'Only files matching this glob, as in find' })),
        ignoreCase: Type.Optional(Type.Boolean()),
        contextLines: Type.Optional(Type.Integer({ minimum: 0, maximum: SEARCH_LIMITS.maxContextLines, description: 'Number of context lines before and after each match (0–10)' })),
        filesOnly: Type.Optional(Type.Boolean({ description: 'Return only the paths of files containing matches' })),
      }),
      replay: 'safe',
      async execute({ pattern, path, glob, ignoreCase, contextLines, filesOnly }, api, context) {
        return result(await grepFiles(rootOf(api.env?.cwd, path), { pattern, glob, ignoreCase, contextLines, filesOnly }, context.abortSignal));
      },
    }),
    effect: 'none',
    content: 'search',
  },
];
