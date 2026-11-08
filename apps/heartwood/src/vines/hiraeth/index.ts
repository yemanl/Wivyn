import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { hiraeth as contract, serve, type MemoryHit, type SessionHit } from '@wivyn/accord';
import { defineTool, defineVine, promptFile, section, Type, type VineTool } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';
import { localDay, localTime, memoryPaths, type MemoryPaths } from './paths.js';
import { memoryFiles, openSearchIndex, type SearchIndex } from './search.js';

/** Characters of each file in the prompt; Vesper keeps the curated files under them (ADR-0018). */
export const MEMORY_LIMITS = { user: 8_000, memory: 12_000 } as const;
const HITS = 10;

export type HiraethApi = {
  /** The memory files for a conversation in `cwd`, or outside any project. */
  paths(cwd?: string): MemoryPaths;
  /** Memory paragraphs and past messages that contain every word of `query`, the index brought up to date first. */
  search(query: string, options?: { project?: string | undefined; except?: string | undefined; limit?: number }): Promise<{ memory: MemoryHit[]; sessions: SessionHit[] }>;
  /** Today's note; empty before anything is written to it. */
  today(): Promise<string>;
  /** Add a section to today's note, which opens with the day as its title. */
  note(text: string): Promise<void>;
  /** Add a section to VESPER.md, headed with the time and `title`: what a curator changed in memory and why, one line each. */
  log(title: string, lines: readonly string[]): Promise<void>;
};

/** A file's text; empty when it does not exist. */
async function textOf(file: string): Promise<string> {
  try { return await readFile(file, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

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
 * Hiraeth: memory as files in the home (ADR-0018). It puts the owner profile, the curated memory and the project's
 * memory in every prompt, after Mien's sections, tells Wivyn where each kind of memory goes, and searches all memory
 * files and past conversations through a full-text index in its own directory. It never calls a model and adds no
 * tool for writing: Wivyn writes the files with its own tools, and so can the owner. Vesper, the curator, adds to the
 * daily note and its log through the api.
 */
export default defineVine(ctx => {
  const { home } = ctx;
  const paths = (cwd?: string) => memoryPaths(home, cwd);
  let index: SearchIndex | undefined;
  let queue = Promise.resolve();
  let writes = Promise.resolve();

  /** Append `text` to `file` after a blank line; a missing file, or folder, is made, the file starting with `title`. One append at a time. */
  function append(file: string, title: string, text: string) {
    const task = writes.then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const current = await textOf(file);
      const gap = !current ? `${title}\n\n` : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
      await appendFile(file, `${gap}${text.trim()}\n`, { mode: 0o600 });
    });
    writes = task.then(() => {}, () => {});
    return task;
  }

  function note(text: string) {
    const now = new Date();
    return append(memoryPaths(home, undefined, now).today, `# ${localDay(now)}`, text);
  }

  function log(title: string, lines: readonly string[]) {
    const now = new Date();
    const line = (text: string) => text.replace(/\s+/g, ' ').trim();
    return append(paths().vesper, '# Vesper', [`## ${localDay(now)} ${localTime(now)} · ${line(title)}`, ...lines.map(text => `- ${line(text)}`)].join('\n'));
  }

  /** One search at a time: each brings the index up to date before it reads. */
  function search(query: string, { project, except, limit = HITS }: Parameters<HiraethApi['search']>[1] & object = {}) {
    const task = queue.then(async () => {
      if (!index) throw new Error('hiraeth_not_started');
      await index.refresh(await memoryFiles(home), ctx.use<ConversationsApi>('conversations'));
      return { memory: index.searchMemory(query, limit), sessions: index.searchSessions(query, limit, { project, except }) };
    });
    queue = task.then(() => {}, () => {});
    return task;
  }

  const memorySearch: VineTool = {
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

  const sessionSearch: VineTool = {
    ...defineTool({
      name: 'session_search',
      description: "Search past conversations for the owner's and your messages containing every word of the query; tool output is not searched. Returns titles, times and snippets, newest and best matches first.",
      parameters: Type.Object({
        query: Type.String({ minLength: 1, maxLength: 200, description: 'Words to find' }),
        project: Type.Optional(Type.String({ maxLength: 4096, description: 'Only conversations in this project directory' })),
      }),
      replay: 'safe',
      async execute({ query, project }, api) {
        const except = await ctx.use<ConversationsApi>('conversations').idOf(api.conversationId);
        const { sessions } = await search(query, { project, except });
        return { output: [{ type: 'text', text: lines(sessions.map(hit => `${hit.title} · ${hit.at.slice(0, 16).replace('T', ' ')} · ${hit.role === 'owner' ? 'owner' : 'Wivyn'}${hit.project ? ` · ${hit.project}` : ''}\n  ${hit.snippet}`), 'No conversation matches.') }] };
      },
    }),
    effect: 'none',
  };

  return {
    name: 'hiraeth',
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
    methods: serve(contract, { search: ({ query, project }) => search(query, { project }) }),
    api: { paths, search, today: () => textOf(paths().today), note, log } satisfies HiraethApi,
    async start() {
      for (const folder of ['memory', 'projects']) await mkdir(join(home, folder), { recursive: true, mode: 0o700 });
      await mkdir(ctx.directory, { recursive: true, mode: 0o700 });
      index = await openSearchIndex(join(ctx.directory, 'index.sqlite'));
    },
    async stop() {
      await Promise.all([queue, writes]);
      index?.close();
      index = undefined;
    },
  };
});
