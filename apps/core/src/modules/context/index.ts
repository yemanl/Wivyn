import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { defineModule, promptFile, section } from '../../runtime/module.js';
import { promptConstants } from './prompts.js';

/** Each injected file is cut here, so one runaway file cannot crowd out the conversation. */
const FILE_LIMIT = 20_000;

/**
 * Context: who Wivyn is and where it runs. Sections render before each request but only changed text is sent again,
 * so files that rarely change keep the provider's prompt cache warm. The date, from the core's clock, is the only daily
 * change. It is the
 * first built-in Module, so its sections come first.
 */
export default defineModule(({ home, now }) => {
  return {
    name: 'context',
    description: 'Identity, project instructions and the environment in every prompt.',
    sections: [
      section('wivyn', () => `${promptConstants.principles}\n\nYour home is ${home}.`, { tag: false }),
      section('soul', () => promptConstants.base),
      section('project', async ({ env }) => {
        if (!env) return undefined;
        for (const name of ['AGENTS.md', 'CLAUDE.md']) {
          const text = await promptFile(join(env.cwd, name), FILE_LIMIT);
          if (text) return `Instructions from ${join(env.cwd, name)}:\n\n${text}`;
        }
        return undefined;
      }),
      section('environment', ({ env }) => [
        `Working directory: ${env?.cwd ?? homedir()}`,
        `Platform: ${platform()}`,
        `Date: ${new Date(now()).toISOString().slice(0, 10)}`,
      ].join('\n')),
    ],
  };
});
