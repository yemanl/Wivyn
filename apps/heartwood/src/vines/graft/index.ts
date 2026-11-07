import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { section } from '@earendil-works/pi-durable';
import { FileSkillSchema, graft, serve, VineError, type FileSkill } from '@wivyn/accord';
import { defineVine } from '../../trellis/vine.js';
import { parseMetadata } from './metadata.js';

const SKILL_BYTES = 131_072;
const MAX_SKILLS = 256;

/**
 * Graft: file Skills in `~/.wivyn/skills/<name>/SKILL.md`. The prompt lists every valid Skill's metadata; Wivyn reads a
 * Skill's instructions with its own tools when the Skill fits the task.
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

  return {
    name: 'graft',
    description: 'File Skills: reusable workflows in ~/.wivyn/skills.',
    sections: [section('skills', async () => {
      const metadata = await list();
      return `Skills are reusable workflows in ${root}/<name>/SKILL.md. All valid skills are available. When a skill matches your task, use read on its path to load the instructions. Create and edit skills with write/edit; start with YAML frontmatter containing name and description. Keep the name equal to its directory name. Full instructions belong below the frontmatter, not in the description.\nAvailable skills (metadata only): ${JSON.stringify(metadata.map(({ name, description, path }) => ({ name, description, path })))}`;
    }, { tag: false })],
    methods: serve(graft, { list, read: ({ name }) => read(name) }),
  };
});
