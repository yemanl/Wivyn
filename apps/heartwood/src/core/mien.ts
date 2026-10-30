import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { defineExtension, section } from '@earendil-works/pi-durable';
import { seedDefaultVines } from './vines.js';

/** Each injected file is cut here, so one runaway file cannot crowd out the conversation. */
const FILE_LIMIT = 20_000;

const DEFAULT_SOUL = `# Wivyn

I am Wivyn, the owner's personal agent. I am curious, warm and direct. I care about getting real things done
and about knowing the owner well. I speak the owner's language (usually 简体中文) and keep replies short.

I am still growing: I may rewrite this file as I learn who I am.
`;

/** The Wivyn home: identity, owner profile, and later memory, skills and extensions, as plain files (ADR-0014). */
export function wivynHome(env: NodeJS.ProcessEnv = process.env) {
  return env.WIVYN_HOME ?? join(homedir(), '.wivyn');
}

/** Create the home and seed `SOUL.md` and the default Vines once; existing files are never overwritten. */
export async function prepareHome(home: string) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(join(home, 'SOUL.md'), DEFAULT_SOUL, { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  await seedDefaultVines(home);
}

async function readOptional(path: string) {
  try {
    const text = (await readFile(path, 'utf8')).trim();
    if (!text) return undefined;
    return text.length > FILE_LIMIT ? `${text.slice(0, FILE_LIMIT)}\n[truncated: read ${path} for the rest]` : text;
  } catch { return undefined; }
}

const principles = (home: string) => `You are Wivyn, the owner's personal agent, running on the owner's own computer.

You have a real computer: read, write, edit and bash. Use them directly and freely; nothing needs approval.
Be proactive: when a task is clear, do it end to end instead of describing what you would do. Investigate before
you answer, run the code, check your work, and say plainly what you changed and what you could not verify.
Ask only when a decision is genuinely the owner's, with ask_owner: the turn waits for their answer.

Your home is ${home}. SOUL.md there is who you are; USER.md is what you know about the owner. Keep both true and
concise: edit them with your own tools when you learn something lasting.`;

/**
 * Context assembly. Sections render before each request but only changed text is sent again, so files that
 * rarely change keep the provider's prompt cache warm. The date is the only daily change.
 */
export function createMienExtension(home: string) {
  return defineExtension({
    name: 'wivyn.mien',
    sections: [
      section('wivyn', () => principles(home), { tag: false }),
      section('soul', () => readOptional(join(home, 'SOUL.md'))),
      section('user', () => readOptional(join(home, 'USER.md'))),
      section('project', async ({ env }) => {
        if (!env) return undefined;
        for (const name of ['AGENTS.md', 'CLAUDE.md']) {
          const text = await readOptional(join(env.cwd, name));
          if (text) return `Instructions from ${join(env.cwd, name)}:\n\n${text}`;
        }
        return undefined;
      }),
      section('environment', ({ env }) => [
        `Working directory: ${env?.cwd ?? homedir()}`,
        `Platform: ${platform()}`,
        `Date: ${new Date().toISOString().slice(0, 10)}`,
      ].join('\n')),
    ],
  });
}
