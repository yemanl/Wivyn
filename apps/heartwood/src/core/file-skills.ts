import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defineExtension, section } from '@earendil-works/pi-durable';
import { FileSkillSchema } from '@wivyn/accord';
import { parseMetadata } from '../graft/metadata.js';

export async function createFileSkills(home: string) {
  const root = join(home, 'skills');
  await mkdir(root, { recursive: true, mode: 0o700 });
  async function read(name: string) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(name)) throw new Error('invalid_request');
    const path = join(root, name, 'SKILL.md');
    const text = await readFile(path, 'utf8');
    if (Buffer.byteLength(text) > 131072) throw new Error('skill_too_large');
    const normalized = text.replace(/\r\n/g, '\n');
    const end = normalized.indexOf('\n---\n', 3);
    if (end < 0) throw new Error('invalid_metadata');
    const metadata = parseMetadata(normalized.slice(0, end + 5));
    if (metadata.name !== name) throw new Error('invalid_metadata');
    return FileSkillSchema.parse({ ...metadata, path, instructions: normalized.slice(end + 5) });
  }
  async function list() {
    const skills = [];
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || skills.length >= 256) continue;
      try { const { instructions: _, ...metadata } = await read(entry.name); skills.push(metadata); } catch { /* Incomplete files can be fixed with the computer tools. */ }
    }
    return skills;
  }
  const extension = defineExtension({ name: 'wivyn.graft.files', sections: [section('skills', async () => {
    const metadata = await list();
    return `Skills are reusable workflows in ${root}/<name>/SKILL.md. All valid skills are available. When a skill matches your task, use read on its path to load the instructions. Create and edit skills with write/edit; start with YAML frontmatter containing name and description. Keep the name equal to its directory name. Full instructions belong below the frontmatter, not in the description.\nAvailable skills (metadata only): ${JSON.stringify(metadata.map(({ name, description, path }) => ({ name, description, path })))}`;
  }, { tag: false })] });
  return { list, read, extension };
}
