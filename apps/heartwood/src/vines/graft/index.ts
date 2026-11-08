import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FileSkillSchema, graft, serve, VineError, type FileSkill } from '@wivyn/accord';
import { defineVine, section } from '@wivyn/vine';
import { parseMetadata } from './metadata.js';

const SKILL_BYTES = 131_072;
const MAX_SKILLS = 256;

export type SkillDraft = { name: string; description: string; instructions: string; origin: string };

export type GraftApi = {
  /** Every valid Skill's metadata, without instructions. */
  list(): Promise<Omit<FileSkill, 'instructions'>[]>;
  /** One Skill with its instructions; `unknown_skill` when there is none by that name. */
  read(name: string): Promise<FileSkill>;
  /**
   * Write a Skill a Vine drafted, marked with that Vine as its `origin`: a new one, or one the same origin drafted
   * before. Any other Skill in that folder, the owner's above all, is never replaced: `skill_exists`. A draft that would
   * not be a valid Skill is refused with `invalid_metadata` or `skill_too_large`.
   */
  draft(skill: SkillDraft): Promise<void>;
};

declare module '@wivyn/vine' {
  interface VineApis { graft: GraftApi }
}

/**
 * Graft: file Skills in `~/.wivyn/skills/<name>/SKILL.md`. The prompt lists every valid Skill's metadata; Wivyn reads a
 * Skill's instructions with its own tools when the Skill fits the task, or when the owner's message starts with `/<name>`.
 * A Skill's `origin` says which Vine drafted it.
 */
export default defineVine(async ({ home }) => {
  const root = join(home, 'skills');
  await mkdir(root, { recursive: true, mode: 0o700 });

  async function read(name: string) {
    const path = join(root, name, 'SKILL.md');
    const text = await readFile(path, 'utf8').catch(() => { throw new VineError('unknown_skill'); });
    if (Buffer.byteLength(text) > SKILL_BYTES) throw new VineError('skill_too_large');
    const normalized = text.replace(/\r\n/g, '\n');
    const end = normalized.indexOf('\n---\n', 3);
    if (end < 0) throw new VineError('invalid_metadata');
    const metadata = parseMetadata(normalized.slice(0, end + 5));
    if (metadata.name !== name) throw new VineError('invalid_metadata');
    return FileSkillSchema.parse({ ...metadata, path, instructions: normalized.slice(end + 5) });
  }

  async function list() {
    const skills: Omit<FileSkill, 'instructions'>[] = [];
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || skills.length >= MAX_SKILLS) continue;
      try { const { instructions: _, ...metadata } = await read(entry.name); skills.push(metadata); } catch { /* an invalid Skill is not offered */ }
    }
    return skills;
  }

  async function draft({ name, description, instructions, origin }: SkillDraft) {
    const header = `---\nname: ${name}\ndescription: ${JSON.stringify(description.replace(/\s+/g, ' ').trim())}\norigin: ${origin}\n---\n`;
    const metadata = parseMetadata(header);
    if (metadata.name !== name || metadata.origin !== origin) throw new VineError('invalid_metadata');
    const text = `${header}${instructions.trim()}\n`;
    if (Buffer.byteLength(text) > SKILL_BYTES) throw new VineError('skill_too_large');
    const folder = join(root, name);
    // A folder holding anything but this origin's valid Skill is not this origin's to replace.
    const existing = await read(name).catch(() => undefined);
    const taken = existing ? existing.origin !== origin : await stat(folder).then(() => true, () => false);
    if (taken) throw new VineError('skill_exists');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = join(folder, `.SKILL.md.${randomUUID()}.tmp`);
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, join(folder, 'SKILL.md'));
  }

  return {
    name: 'graft',
    description: 'File Skills: reusable workflows in ~/.wivyn/skills.',
    sections: [section('skills', async () => {
      const metadata = await list();
      return `Skills are reusable workflows in ${root}/<name>/SKILL.md. All valid skills are available. When a skill matches your task, use read on its path to load the instructions. A message that starts with /<name> of a skill asks for that skill: load it first. Create and edit skills with write/edit; start with YAML frontmatter containing name and description. Keep the name equal to its directory name. Full instructions belong below the frontmatter, not in the description. A skill with an origin was drafted by that part of Wivyn; fix it when it is wrong.\nAvailable skills (metadata only): ${JSON.stringify(metadata.map(({ name, description, origin, path }) => ({ name, description, ...origin ? { origin } : {}, path })))}`;
    }, { tag: false })],
    methods: serve(graft, { list, read: ({ name }) => read(name) }),
    api: { list, read, draft } satisfies GraftApi,
  };
});
