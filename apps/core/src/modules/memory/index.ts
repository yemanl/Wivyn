import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { memory as contract, serve, type MemoryHit, type SessionHit } from '@wivyn/protocol';
import { defineTool, defineModule, promptFile, section, Type, ModuleError, type ModuleTool } from '../../runtime/module.js';
import { memoryFileStore, watchMemory, type MemoryKind } from './files.js';
import { localDay, localTime, memoryPaths, type MemoryPaths } from './paths.js';
import { memoryFiles, openSearchIndex, type SearchIndex } from './search.js';

/** Characters of each file in the prompt; Vesper keeps the curated files under them (ADR-0018). */
const MEMORY_LIMITS = { user: 8_000, memory: 12_000 } as const;
const HITS = 10;
/** One line of a memory section: its whitespace collapsed. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export type MemoryApi = {
  /** Characters of `USER.md` and of each `MEMORY.md` in the prompt; `replace` refuses text over them. */
  readonly limits: { readonly user: number; readonly memory: number };
  /** Today in local time, as the daily notes name their day: `YYYY-MM-DD`. */
  today(): string;
  /** The memory files for a conversation in `cwd`, or outside any project. */
  paths(cwd?: string): MemoryPaths;
  /** Memory paragraphs and past messages that contain every word of `query`, the index brought up to date first. */
  search(query: string, options?: { project?: string | undefined; except?: string | undefined; limit?: number }): Promise<{ memory: MemoryHit[]; sessions: SessionHit[] }>;
  /**
   * A memory file's text; empty when it does not exist. Any other path is refused with `not_memory_file`, and a path
   * through a symbolic link with `symbolic_link`, here and in `replace`.
   */
  read(file: string): Promise<string>;
  /**
   * Replace a curated file (`USER.md`, `MEMORY.md` or a project's `MEMORY.md`) whole, atomically. Text over the file's
   * limit is refused with `over_limit`, any other path with `not_memory_file`.
   */
  replace(file: string, text: string): Promise<void>;
  /** The daily notes of the last `days` days, today included, that have text; newest first. */
  notes(days: number): Promise<{ day: string; text: string }[]>;
  /** Add a section to today's note headed with the time and `title`, if any, one line each; the note opens with the day. */
  note(lines: readonly string[], title?: string): Promise<void>;
  /**
   * Add a section to VESPER.md headed with the time and `title`, one line each: what a curator changed in memory and
   * why. Given `at`, the time of a run that may be repeated, the same section is written only once.
   */
  log(title: string, lines: readonly string[], at?: Date): Promise<void>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { memory: MemoryApi }
}

/** The prompt limit of each kind of curated file. */
const LIMITS: Partial<Record<MemoryKind, number>> = { user: MEMORY_LIMITS.user, memory: MEMORY_LIMITS.memory, project: MEMORY_LIMITS.memory };

/** How Wivyn keeps its memory: which file holds what, where it is, and when to write. */
function guide(paths: MemoryPaths): string {
  return [
    'You remember across conversations through Markdown files. They are yours: read them, and write them with write and edit when you learn something worth keeping.',
    '',
    `- ${paths.user}: who the owner is: preferences, habits, background. Shown in every conversation.`,
    `- ${paths.memory}: lasting facts and lessons worth having in every conversation.`,
    ...paths.project ? [`- ${paths.project}: this project's conventions, commands and pitfalls. Shown in this project's conversations.`] : [],
    `- ${paths.today}: today's notes: what you did, tried and observed. Not shown; add to it as you go.`,
    '',
    'Write when the owner tells you something lasting about themselves or asks you to remember something, and when you learn a command, convention or pitfall that will matter again. Keep the files short and true: fix or remove what is outdated, and keep USER.md under 8,000 characters and each MEMORY.md under 12,000. Never write secrets such as keys or passwords.',
    '',
    'What is not shown is still findable: memory_search looks through every memory file, daily notes included, and session_search through past conversations. Search before asking the owner something they may have told you.',
  ].join('\n');
}

const lines = (items: readonly string[], none: string) => items.length ? items.join('\n') : none;

/**
 * Memory: memory as files in the home (ADR-0018). It puts the owner profile, the curated memory and the project's
 * memory in every prompt, after Context's sections, tells Wivyn where each kind of memory goes, and searches all memory
 * files and past conversations through a full-text index in its own directory. It never calls a model and adds no
 * tool for writing: Wivyn writes the files with its own tools, and so can the owner, on the Memory page through the
 * methods. Vesper, the curator, reads and writes memory through the api. Both accept only the memory files, and the
 * window hears `changed` whenever one changes.
 */
export default defineModule(ctx => {
  const { home } = ctx;
  const clock = () => new Date(ctx.now());
  const paths = (cwd?: string) => memoryPaths(home, cwd, clock());
  let index: SearchIndex | undefined;
  let queue = Promise.resolve();
  let watching: ReturnType<typeof watchMemory> | undefined;
  const files = memoryFileStore(home, () => watching?.touched());

  async function replace(file: string, text: string) {
    const limit = LIMITS[await files.guard(file)];
    if (limit === undefined) throw new ModuleError('not_memory_file');
    if (text.trim().length > limit) throw new ModuleError('over_limit');
    await files.write(file, text);
  }

  async function notes(days: number) {
    const now = clock();
    const found: { day: string; text: string }[] = [];
    for (let back = 0; back < days; back++) {
      const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12);
      const text = (await files.read(memoryPaths(home, undefined, date).today)).trim();
      if (text) found.push({ day: localDay(date), text });
    }
    return found;
  }

  function note(lines: readonly string[], title?: string) {
    const now = clock();
    const heading = `## ${localTime(now)}${title ? ` · ${oneLine(title)}` : ''}`;
    return files.append(memoryPaths(home, undefined, now).today, `# ${localDay(now)}`, [heading, ...lines.map(text => `- ${oneLine(text)}`)].join('\n'));
  }

  function log(title: string, lines: readonly string[], at?: Date) {
    const when = at ?? clock();
    const heading = `## ${localDay(when)} ${localTime(when)} · ${oneLine(title)}`;
    return files.append(paths().vesper, '# Vesper', [heading, ...lines.map(text => `- ${oneLine(text)}`)].join('\n'), at !== undefined);
  }

  /** The project directories of the conversations, so a project with no memory yet can be given one. */
  async function projects() {
    return (await ctx.use('conversations').list()).flatMap(conversation => conversation.project ? [conversation.project.cwd] : []);
  }

  /** One search at a time: each brings the index up to date before it reads. */
  function search(query: string, { project, except, limit = HITS }: Parameters<MemoryApi['search']>[1] & object = {}) {
    const task = queue.then(async () => {
      if (!index) throw new Error('memory_not_started');
      await index.refresh(await memoryFiles(home), ctx.use('conversations'));
      return { memory: index.searchMemory(query, limit), sessions: index.searchSessions(query, limit, { project, except }) };
    });
    queue = task.then(() => {}, () => {});
    return task;
  }

  const memorySearch: ModuleTool = {
    ...defineTool({
      name: 'memory_search',
      description: 'Search your memory files (USER.md, MEMORY.md, every project memory, daily notes) for paragraphs containing every word of the query. Words match inside text, so Chinese needs no spaces. Returns paths, lines and snippets; read the file for the rest.',
      parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 200, description: 'Words to find' }) }),
      replay: 'safe',
      async execute({ query }) {
        const { memory } = await search(query);
        return { output: [{ type: 'text', text: lines(memory.map(hit => `${hit.path}:${hit.line}\n  ${hit.snippet}`), 'No memory matches.') }] };
      },
    }),
    effect: 'none',
  };

  const sessionSearch: ModuleTool = {
    ...defineTool({
      name: 'session_search',
      description: "Search past conversations for the owner's and your messages containing every word of the query; tool output is not searched. Returns titles, times and snippets, newest and best matches first.",
      parameters: Type.Object({
        query: Type.String({ minLength: 1, maxLength: 200, description: 'Words to find' }),
        project: Type.Optional(Type.String({ maxLength: 4096, description: 'Only conversations in this project directory' })),
      }),
      replay: 'safe',
      async execute({ query, project }, api) {
        const except = await ctx.use('conversations').rootOf(api.conversationId);
        const { sessions } = await search(query, { project, except });
        return { output: [{ type: 'text', text: lines(sessions.map(hit => `${hit.title} · ${hit.at.slice(0, 16).replace('T', ' ')} · ${hit.role === 'owner' ? 'owner' : 'Wivyn'}${hit.project ? ` · ${hit.project}` : ''}\n  ${hit.snippet}`), 'No conversation matches.') }] };
      },
    }),
    effect: 'none',
  };

  return {
    name: 'memory',
    description: 'Memory as files: the owner, lasting facts and project memory in every prompt, and search over memory and past conversations.',
    sections: [
      section('remembering', ({ agent }) => guide(paths(agent.cwd))),
      section('user', () => promptFile(paths().user, MEMORY_LIMITS.user)),
      section('memory', () => promptFile(paths().memory, MEMORY_LIMITS.memory)),
      section('project-memory', async ({ agent }) => {
        const file = paths(agent.cwd).project;
        const text = file && await promptFile(file, MEMORY_LIMITS.memory);
        return text ? `Memory of the project in ${agent.cwd}:\n\n${text}` : undefined;
      }),
    ],
    tools: [memorySearch, sessionSearch],
    methods: serve(contract, {
      files: async () => ({ files: await files.list(await projects()) }),
      read: async ({ path }) => ({ path, text: await files.read(path) }),
      write: async ({ path, text }) => { await files.write(path, text); return null; },
      remove: async ({ path }) => { await files.remove(path); return null; },
      search: ({ query, project }) => search(query, { project }),
    }),
    api: { limits: MEMORY_LIMITS, today: () => localDay(clock()), paths, search, read: files.read, replace, notes, note, log } satisfies MemoryApi,
    async start() {
      for (const folder of ['memory', 'projects']) await mkdir(join(home, folder), { recursive: true, mode: 0o700 });
      await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
      index = await openSearchIndex(join(ctx.directory, 'index.sqlite'));
      watching = watchMemory(home, () => ctx.emit('changed', {}));
    },
    async stop() {
      await Promise.all([queue, files.settled()]);
      watching?.stop();
      watching = undefined;
      index?.close();
      index = undefined;
    },
  };
});
