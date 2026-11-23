import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FileSkillSchema, skills, serve, ModuleError, type FileSkill } from '@wivyn/protocol';
import { defineModule, section } from '../../runtime/module.js';
import { parseMetadata } from './metadata.js';

const SKILL_BYTES = 131_072;
const MAX_SKILLS = 256;

export type SkillsApi = {
  /** Every valid Skill's metadata, without instructions. */
  list(options?: { conversationId?: string | undefined; cwd?: string | undefined }): Promise<Omit<FileSkill, 'instructions'>[]>;
  /** One Skill with its instructions; `unknown_skill` when there is none by that name. */
  read(name: string, options?: { conversationId?: string | undefined; cwd?: string | undefined }): Promise<FileSkill>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { skills: SkillsApi }
}

function extractCommands(instructions: string): string[] | undefined {
  const commands: string[] = [];
  const tableMatch = instructions.match(/##\s+Commands[\s\S]*?(?:\n##|\n#[^#]|$)/i);
  if (tableMatch) {
    const rows = tableMatch[0].split('\n');
    for (const row of rows) {
      const match = /^\s*\|\s*`([a-z0-9_-]+)(?:\s+[^`]*)?`\s*\|/.exec(row);
      if (match && match[1] && !commands.includes(match[1]) && commands.length < 64) {
        commands.push(match[1]);
      }
    }
  }
  return commands.length ? commands : undefined;
}

/**
 * Skills: file Skills in `~/.wivyn/skills/<name>/SKILL.md` and standard project/user `.agents/skills`.
 * The prompt lists every valid Skill's metadata with its base directory; Wivyn reads a
 * Skill's instructions with its own tools when the Skill fits the task, or when the owner's message starts with `/<name>`.
 * A Skill's `origin` says which Module drafted it.
 */
export default defineModule(async ctx => {
  const { home } = ctx;
  const root = join(home, 'skills');
  await mkdir(root, { recursive: true, mode: 0o700 });

  async function resolveCwd(options?: { conversationId?: string | undefined; cwd?: string | undefined }): Promise<string | null> {
    if (options?.cwd) return options.cwd;
    if (options?.conversationId && ctx.has('conversations')) {
      try {
        const convs = await ctx.use('conversations').workspaces();
        const target = convs.find(c => c.conversationId === options.conversationId);
        if (target?.project?.cwd) return target.project.cwd;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  function getSkillRoots(cwd: string | null): { dir: string; scope: 'project' | 'global' }[] {
    const roots: { dir: string; scope: 'project' | 'global' }[] = [];
    const seen = new Set<string>();

    function add(dir: string, scope: 'project' | 'global') {
      const normalized = join(dir);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        roots.push({ dir: normalized, scope });
      }
    }

    if (cwd) {
      add(join(cwd, '.agents', 'skills'), 'project');
      add(join(cwd, '.wivyn', 'skills'), 'project');
    }

    add(join(home, 'skills'), 'global');

    return roots;
  }

  async function readFromPath(path: string, expectedName: string, scope?: 'project' | 'global'): Promise<FileSkill> {
    const [folderInfo, fileInfo] = await Promise.all([
      stat(dirname(path)).catch(() => null),
      stat(path).catch(() => null),
    ]);
    if (!folderInfo?.isDirectory() || !fileInfo?.isFile()) {
      throw new ModuleError('unknown_skill');
    }
    const text = await readFile(path, 'utf8').catch(() => { throw new ModuleError('unknown_skill'); });
    if (Buffer.byteLength(text) > SKILL_BYTES) throw new ModuleError('skill_too_large');
    const normalized = text.replace(/\r\n/g, '\n');
    const end = normalized.indexOf('\n---\n', 3);
    if (end < 0) throw new ModuleError('invalid_metadata');
    const metadata = parseMetadata(normalized.slice(0, end + 5));
    if (metadata.name !== expectedName) throw new ModuleError('invalid_metadata');
    const instructions = normalized.slice(end + 5);
    const commands = extractCommands(instructions);
    return FileSkillSchema.parse({
      ...metadata,
      path,
      instructions,
      ...scope ? { scope } : {},
      ...commands ? { commands } : {},
    });
  }

  async function read(name: string, options?: { conversationId?: string | undefined; cwd?: string | undefined }) {
    const cwd = await resolveCwd(options);
    const roots = getSkillRoots(cwd);
    for (const { dir, scope } of roots) {
      const path = join(dir, name, 'SKILL.md');
      try {
        return await readFromPath(path, name, scope);
      } catch (error) {
        if ((error as ModuleError).code === 'unknown_skill') continue;
        throw error;
      }
    }
    if (ctx.has('plugins')) {
      const pluginSkills = await ctx.use('plugins').getEnabledSkills(cwd ?? undefined).catch(() => []);
      const found = pluginSkills.find(item => item.name === name);
      if (found) {
        return FileSkillSchema.parse({
          name: found.name,
          description: found.description,
          plugin: found.plugin,
          ...(found.icon ? { icon: found.icon } : {}),
          path: found.path,
          instructions: found.instructions,
          scope: 'global',
          ...(found.commands ? { commands: [...found.commands] } : {}),
        });
      }
    }
    throw new ModuleError('unknown_skill');
  }

  async function list(options?: { conversationId?: string | undefined; cwd?: string | undefined }) {
    const cwd = await resolveCwd(options);
    const roots = getSkillRoots(cwd);
    const skills = new Map<string, Omit<FileSkill, 'instructions'>>();

    for (const { dir, scope } of roots) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if ((!entry.isDirectory() && !entry.isSymbolicLink()) || skills.has(entry.name) || skills.size >= MAX_SKILLS) continue;
        try {
          const fullSkill = await readFromPath(join(dir, entry.name, 'SKILL.md'), entry.name, scope);
          const { instructions: _, ...metadata } = fullSkill;
          skills.set(entry.name, metadata);
        } catch {
          /* an invalid Skill is not offered */
        }
      }
    }
    if (ctx.has('plugins')) {
      const pluginSkills = await ctx.use('plugins').getEnabledSkills(cwd ?? undefined).catch(() => []);
      for (const item of pluginSkills) {
        if (skills.has(item.name) || skills.size >= MAX_SKILLS) continue;
        skills.set(item.name, FileSkillSchema.parse({
          name: item.name,
          description: item.description,
          plugin: item.plugin,
          ...(item.icon ? { icon: item.icon } : {}),
          path: item.path,
          scope: 'global',
          ...(item.commands ? { commands: [...item.commands] } : {}),
        }));
      }
    }
    return Array.from(skills.values());
  }

  return {
    name: 'skills',
    description: `File Skills: reusable workflows in ${root} and project .agents/skills.`,
    sections: [section('skills', async ({ env }) => {
      const metadata = await list({ cwd: env?.cwd });
      return `Skills are reusable workflows. All valid skills are available. When a skill matches your task, use read on its path to load the instructions. A message that starts with /<name> of a skill asks for that skill: load it first. Each skill's directory (<skill-base-dir>) holds its SKILL.md along with any reference guides or executable scripts. Create and edit skills with write/edit; start with YAML frontmatter containing name and description. Keep the name equal to its directory name. Full instructions belong below the frontmatter, not in the description. A skill with an origin was drafted by that part of Wivyn; fix it when it is wrong.\nAvailable skills (metadata only): ${JSON.stringify(metadata.map(({ name, description, origin, path, scope, commands }) => ({
        name,
        description,
        path,
        baseDir: dirname(path),
        ...origin ? { origin } : {},
        ...scope ? { scope } : {},
        ...commands?.length ? { commands } : {},
      })))}`;
    }, { tag: false })],
    methods: serve(skills, {
      list: async input => list(input),
      read: async ({ name, ...options }) => read(name, options),
    }),
    api: { list, read } satisfies SkillsApi,
  };
});
