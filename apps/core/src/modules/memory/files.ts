import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import type { MemoryFile } from '@wivyn/protocol';
import { ModuleError } from '../../runtime/module.js';
import { projectKey } from './paths.js';

export type MemoryKind = MemoryFile['kind'];

const NOTE = /^\d{4}-\d{2}-\d{2}\.md$/;

/** A file's text; empty when it does not exist. */
async function textOf(file: string): Promise<string> {
  try { return await readFile(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/**
 * The memory files of a home and the only way Memory touches them (ADR-0018). Every path is checked first: it must be
 * absolute and normal, name a memory file by its place in the home, and reach it through no symbolic link. Writes
 * happen one at a time, replace a file whole and atomically, and make a missing folder; `changed` is called after each.
 */
export function memoryFileStore(home: string, changed: () => void = () => {}) {
  let writes = Promise.resolve();

  /** The kind of memory file `file` is, by its place in the home; undefined for any other path. */
  function kindOf(file: string): MemoryKind | undefined {
    const parts = relative(home, file).split(sep);
    if (parts.length === 1) return ({ 'USER.md': 'user', 'MEMORY.md': 'memory', 'VESPER.md': 'vesper' } as const)[parts[0]!];
    if (parts.length === 2 && parts[0] === 'memory' && NOTE.test(parts[1]!)) return 'note';
    if (parts.length === 3 && parts[0] === 'projects' && parts[1] && !parts[1].startsWith('.') && parts[2] === 'MEMORY.md') return 'project';
    return undefined;
  }

  /** The file's kind, or `not_memory_file` for any other path and `symbolic_link` for a link on the way to it. */
  async function guard(file: string): Promise<MemoryKind> {
    const kind = isAbsolute(file) && normalize(file) === file ? kindOf(file) : undefined;
    if (!kind) throw new ModuleError('not_memory_file');
    for (let at = file; at !== home; at = dirname(at)) {
      if ((await lstat(at).catch(() => undefined))?.isSymbolicLink()) throw new ModuleError('symbolic_link');
    }
    return kind;
  }

  function serially(write: () => Promise<void>) {
    const task = writes.then(write).then(changed);
    writes = task.then(() => {}, () => {});
    return task;
  }

  async function write(file: string, text: string) {
    await guard(file);
    return serially(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, file);
    });
  }

  /** One row of the list: a file that does not exist yet has no time. */
  async function row(path: string, kind: MemoryKind, name: string, project: string | null = null): Promise<MemoryFile> {
    const info = await lstat(path).catch(() => undefined);
    const file = info?.isFile() ? info : undefined;
    return { path, kind, name, project, size: file?.size ?? 0, modified: file ? file.mtime.toISOString() : null };
  }

  /** The folders and files in `folder` that are not links. */
  async function entries(folder: string) {
    return (await readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => !entry.isSymbolicLink());
  }

  return {
    kindOf,
    guard,
    async read(file: string) { await guard(file); return textOf(file); },
    write,
    async remove(file: string) {
      await guard(file);
      return serially(() => rm(file, { force: true }));
    },
    /** Append `text` after a blank line, unless `once` and it is there already; a missing file starts with `title`. */
    async append(file: string, title: string, text: string, once = false) {
      await guard(file);
      return serially(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const current = await textOf(file);
        if (once && current.includes(`${text.trim()}\n`)) return;
        const gap = !current ? `${title}\n\n` : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
        await appendFile(file, `${gap}${text.trim()}\n`, { mode: 0o600 });
      });
    },
    /**
     * Every memory file: `USER.md` and `MEMORY.md` even before they are written, each project's memory (also for the
     * projects in `projects`, by directory, that have none yet), the daily notes newest first, and `VESPER.md`.
     */
    async list(projects: readonly string[]): Promise<MemoryFile[]> {
      const cwds = new Map(projects.map(cwd => [projectKey(cwd), cwd]));
      const keys = new Set([...(await entries(join(home, 'projects'))).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name), ...cwds.keys()]);
      const notes = (await entries(join(home, 'memory'))).filter(entry => entry.isFile() && NOTE.test(entry.name)).map(entry => entry.name).sort().reverse();
      return Promise.all([
        row(join(home, 'USER.md'), 'user', 'USER.md'),
        row(join(home, 'MEMORY.md'), 'memory', 'MEMORY.md'),
        ...[...keys].sort().map(key => row(join(home, 'projects', key, 'MEMORY.md'), 'project', key, cwds.get(key) ?? null)),
        ...notes.map(name => row(join(home, 'memory', name), 'note', name.slice(0, -3))),
        row(join(home, 'VESPER.md'), 'vesper', 'VESPER.md'),
      ]);
    },
    /** Wait for the writes in flight. */
    settled: () => writes,
  };
}
export type MemoryFileStore = ReturnType<typeof memoryFileStore>;

/**
 * Call `changed` shortly after any memory file changes, whoever changed it: the curated files and the log in the home,
 * the daily notes and every project's memory. `touched` says one changed without waiting for the file system to tell,
 * as Memory does after its own writes; changes close together are told once.
 */
export function watchMemory(home: string, changed: () => void): { touched(): void; stop(): void } {
  let timer: NodeJS.Timeout | undefined;
  const soon = () => { clearTimeout(timer); timer = setTimeout(changed, 100); };
  const top = new Set(['USER.md', 'MEMORY.md', 'VESPER.md']);
  const watchers = [
    watch(home, (_, name) => { if (name && top.has(String(name))) soon(); }),
    watch(join(home, 'memory'), soon),
    watch(join(home, 'projects'), { recursive: true }, soon),
  ];
  for (const watcher of watchers) watcher.on('error', () => {});
  return {
    touched: soon,
    stop() {
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
    },
  };
}
