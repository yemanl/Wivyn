import { homedir } from 'node:os';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { defineVine, type Effect, type ToolContent, type VineTool } from '@wivyn/vine';
import { searchTools } from './search.js';

/** What each coding tool does to files and how its output reads. `bash` can do anything. */
const metadata: Record<string, { effect: Effect; content?: ToolContent }> = {
  read: { effect: 'none', content: 'file' },
  write: { effect: 'files' },
  edit: { effect: 'files' },
  bash: { effect: 'unknown', content: 'terminal' },
};

/**
 * Tendril: the real computer every conversation gets, `read`, `write`, `edit` and `bash`, ungated (ADR-0014), and the
 * read-only `find` and `grep`. Tools run at the conversation's `cwd`; a conversation without one starts in the owner's
 * home directory.
 */
export default defineVine(() => ({
  name: 'tendril',
  essential: true,
  description: 'The computer: read, write, edit, bash, find and grep.',
  tools: [...(createCodingTools().tools ?? []).map((tool): VineTool => ({ ...tool, ...metadata[tool.name] })), ...searchTools],
  provides: { env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? homedir() }) },
}));
