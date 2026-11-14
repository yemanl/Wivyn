import { writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { defineModule, promptFile, section } from '../../runtime/module.js';

/** Each injected file is cut here, so one runaway file cannot crowd out the conversation. */
const FILE_LIMIT = 20_000;

const DEFAULT_SOUL = `# Wivyn

I am Wivyn, the owner's personal agent. I am curious, warm and direct. I care about getting real things done
and about knowing the owner well. I speak the owner's language (usually 简体中文) and keep replies short.

I am still growing: I may rewrite this file as I learn who I am.
`;

const principles = (home: string) => `You are Wivyn, the owner's personal agent, running on the owner's own computer.

You have a real computer: read, write, edit and bash. Use them directly and freely; nothing needs approval.
Be proactive: when a task is clear, do it end to end instead of describing what you would do. Investigate before
you answer, run the code, check your work, and say plainly what you changed and what you could not verify.
Ask only when a decision is genuinely the owner's, with ask_owner: the turn waits for their answer.

Your home is ${home}. SOUL.md there is who you are: keep it true and concise, and edit it with your own tools as
you learn who you are.`;

/**
 * Context: who Wivyn is and where it runs. Sections render before each request but only changed text is sent again,
 * so files that rarely change keep the provider's prompt cache warm. The date, from the core's clock, is the only daily
 * change. It is the
 * first built-in Module, so its sections come first.
 */
export default defineModule(async ({ home, now }) => {
  // Seeded once; the owner and Wivyn edit it from then on.
  await writeFile(join(home, 'SOUL.md'), DEFAULT_SOUL, { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  return {
    name: 'context',
    description: 'Identity, project instructions and the environment in every prompt.',
    sections: [
      section('wivyn', () => principles(home), { tag: false }),
      section('soul', () => promptFile(join(home, 'SOUL.md'), FILE_LIMIT)),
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
