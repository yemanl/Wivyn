import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defineVine, promptFile, section } from '@wivyn/vine';
import { memoryPaths, type MemoryPaths } from './paths.js';

/** Characters of each file in the prompt; Vesper keeps the curated files under them (ADR-0018). */
export const MEMORY_LIMITS = { user: 8_000, memory: 12_000 } as const;

export type HiraethApi = {
  /** The memory files for a conversation in `cwd`, or outside any project. */
  paths(cwd?: string): MemoryPaths;
};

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
  ].join('\n');
}

/**
 * Hiraeth: memory as files in the home (ADR-0018). It puts the owner profile, the curated memory and the project's
 * memory in every prompt, after Mien's sections, and tells Wivyn where each kind of memory goes. It never calls a
 * model and adds no tool for writing: Wivyn writes the files with its own tools, and so can the owner.
 */
export default defineVine(({ home }) => {
  const paths = (cwd?: string) => memoryPaths(home, cwd);
  return {
    name: 'hiraeth',
    description: 'Memory as files: the owner, lasting facts and project memory in every prompt.',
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
    api: { paths } satisfies HiraethApi,
    async start() {
      for (const folder of ['memory', 'projects']) await mkdir(join(home, folder), { recursive: true, mode: 0o700 });
    },
  };
});
