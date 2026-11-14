import type { MemoryPaths } from './paths.js';

export const promptConstants = {
  introduction: 'You remember across conversations through Markdown files. They are yours: read them, and write them with write and edit when you learn something worth keeping.',
  writing: 'Write when the owner tells you something lasting about themselves or asks you to remember something, and when you learn a command, convention or pitfall that will matter again. Keep the files short and true: fix or remove what is outdated, and keep USER.md under 8,000 characters and each MEMORY.md under 12,000. Never write secrets such as keys or passwords.',
  searching: 'What is not shown is still findable: memory_search looks through every memory file, daily notes included, and session_search through past conversations. Search before asking the owner something they may have told you.',
  memorySearch: 'Search your memory files (USER.md, MEMORY.md, every project memory, daily notes) for paragraphs containing every word of the query. Words match inside text, so Chinese needs no spaces. Returns paths, lines and snippets; read the file for the rest.',
  sessionSearch: "Search past conversations for the owner's and your messages containing every word of the query; tool output is not searched. Returns titles, times and snippets, newest and best matches first.",
  owner: 'who the owner is: preferences, habits, background. Shown in every conversation.',
  lasting: 'lasting facts and lessons worth having in every conversation.',
  project: "this project's conventions, commands and pitfalls. Shown in this project's conversations.",
  notes: "today's notes: what you did, tried and observed. Not shown; add to it as you go.",
} as const;

export function guide(paths: MemoryPaths): string {
  return [
    promptConstants.introduction,
    '',
    `- ${paths.user}: ${promptConstants.owner}`,
    `- ${paths.memory}: ${promptConstants.lasting}`,
    ...paths.project ? [`- ${paths.project}: ${promptConstants.project}`] : [],
    `- ${paths.today}: ${promptConstants.notes}`,
    '',
    promptConstants.writing,
    '',
    promptConstants.searching,
  ].join('\n');
}
