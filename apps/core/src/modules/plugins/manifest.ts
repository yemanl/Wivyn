import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import type { PluginUserConfigField } from '@wivyn/protocol';
import { parseMetadata } from '../skills/metadata.js';
import { resolveLocalPluginIcon, type McpProtocolIcon } from './icons.js';

export type PluginVarMap = {
  readonly pluginRoot: string;
  readonly pluginData: string;
  readonly projectDir?: string | undefined;
  readonly userConfig?: Readonly<Record<string, string>> | undefined;
};

export type PluginSkillEntry = {
  /** Exposed name (e.g. `plugin:review` or `plugin` when single-skill matches plugin name). */
  readonly name: string;
  readonly shortName: string;
  readonly kind: 'skill' | 'command';
  readonly description: string;
  readonly path: string;
  readonly instructions: string;
  readonly commands?: readonly string[] | undefined;
  readonly plugin: string;
  readonly icon?: string | undefined;
};

export type PluginMcpEntry = {
  readonly name: string;
  readonly plugin: string;
  readonly icon?: string | undefined;
  readonly config:
    | { readonly command: string; readonly args: string[]; readonly env: Record<string, string>; readonly cwd?: string | undefined }
    | { readonly url: string; readonly headers: Record<string, string> };
};

export type PluginLspEntry = {
  readonly id: string;
  readonly displayName: string;
  readonly extensions: readonly string[];
  readonly command: string;
  readonly args: readonly string[];
  readonly rootMarkers: readonly string[];
  readonly extensionToLanguage: Readonly<Record<string, string>>;
  readonly installHint?: string | undefined;
  readonly plugin: string;
  readonly icon?: string | undefined;
};

export type ParsedPlugin = {
  readonly name: string;
  readonly displayName: string;
  readonly version?: string | undefined;
  readonly description: string;
  readonly author?: string | undefined;
  readonly homepage?: string | undefined;
  readonly icon?: string | undefined;
  readonly skills: readonly PluginSkillEntry[];
  readonly mcpServers: readonly PluginMcpEntry[];
  readonly lspServers: readonly PluginLspEntry[];
  readonly userConfig: readonly PluginUserConfigField[];
  readonly warnings: readonly string[];
};

const SKILL_BYTES = 131_072;

export function sanitizePluginDataSlug(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function expandPluginVars(text: string, vars: PluginVarMap): string {
  return text.replace(/\$\{(CLAUDE_PLUGIN_ROOT|WIVYN_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|WIVYN_PLUGIN_DATA|CLAUDE_PROJECT_DIR|WIVYN_PROJECT_DIR|user_config\.([a-zA-Z0-9_-]+))\}/g, (match, key: string, cfgKey?: string) => {
    if (key === 'CLAUDE_PLUGIN_ROOT' || key === 'WIVYN_PLUGIN_ROOT') return vars.pluginRoot;
    if (key === 'CLAUDE_PLUGIN_DATA' || key === 'WIVYN_PLUGIN_DATA') return vars.pluginData;
    if (key === 'CLAUDE_PROJECT_DIR' || key === 'WIVYN_PROJECT_DIR') return vars.projectDir ?? vars.pluginRoot;
    if (cfgKey) return vars.userConfig?.[cfgKey] ?? '';
    return match;
  });
}

function expandDeep<T>(value: T, vars: PluginVarMap): T {
  if (typeof value === 'string') return expandPluginVars(value, vars) as T;
  if (Array.isArray(value)) return value.map(item => expandDeep(item, vars)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandDeep(v, vars);
    return out as T;
  }
  return value;
}

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !rel.includes('\0'));
}

async function readJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function extractCommandsTable(instructions: string): string[] | undefined {
  const commands: string[] = [];
  const tableMatch = instructions.match(/##\s+Commands[\s\S]*?(?:\n##|\n#[^#]|$)/i);
  if (tableMatch) {
    for (const row of tableMatch[0].split('\n')) {
      const match = /^\s*\|\s*`([a-z0-9_-]+)(?:\s+[^`]*)?`\s*\|/.exec(row);
      if (match?.[1] && !commands.includes(match[1]) && commands.length < 64) {
        commands.push(match[1]);
      }
    }
  }
  return commands.length ? commands : undefined;
}

function parseFrontmatterLoose(raw: string): { name?: string; description?: string; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    const firstLine = normalized.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#')) ?? '';
    return { description: firstLine.slice(0, 200), body: normalized };
  }
  const end = normalized.indexOf('\n---\n', 3);
  if (end < 0) return { body: normalized };
  const header = normalized.slice(0, end + 5);
  const body = normalized.slice(end + 5);
  try {
    const meta = parseMetadata(header);
    return { name: meta.name, description: meta.description, body };
  } catch {
    // Fallback for Claude Code skills/commands that omit `name` in frontmatter
    let name: string | undefined;
    let description: string | undefined;
    for (const line of header.slice(4, -5).split('\n')) {
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
      if (!m) continue;
      const val = m[2]!.trim().replace(/^['"]|['"]$/g, '');
      if (m[1] === 'name' && val) name = val;
      if (m[1] === 'description' && val) description = val;
    }
    return { ...(name ? { name } : {}), ...(description ? { description } : {}), body };
  }
}

function normalizeSkillSlug(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'skill';
}

function namespacedSkillName(pluginName: string, shortName: string): string {
  const p = normalizeSkillSlug(pluginName);
  const s = normalizeSkillSlug(shortName);
  return s === p ? p : `${p}:${s}`;
}

function formatAuthor(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 200);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim().slice(0, 200);
  }
  return undefined;
}

function parseUserConfigSchema(raw: unknown, savedValues: Readonly<Record<string, string>>): PluginUserConfigField[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const fields: PluginUserConfigField[] = [];
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const type = obj.type === 'number' || obj.type === 'boolean' ? obj.type : 'string';
    const sensitive = Boolean(obj.sensitive);
    const required = Boolean(obj.required);
    const saved = savedValues[key];
    const isSet = typeof saved === 'string' && saved.length > 0;
    const defaultValue = obj.default !== undefined ? String(obj.default) : undefined;
    fields.push({
      key,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 200) : key,
      ...(typeof obj.description === 'string' && obj.description.trim() ? { description: obj.description.trim().slice(0, 1000) } : {}),
      type,
      sensitive,
      required,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      isSet,
      ...(!sensitive && isSet ? { value: saved } : {}),
    });
  }
  return fields;
}

async function collectSkillsFromDir(
  dir: string,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
  out: Map<string, PluginSkillEntry>,
) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillPath = join(dir, entry.name, 'SKILL.md');
    const text = await readFile(skillPath, 'utf8').catch(() => null);
    if (!text || Buffer.byteLength(text) > SKILL_BYTES) continue;
    const parsed = parseFrontmatterLoose(text);
    const shortName = parsed.name || entry.name;
    const fullName = namespacedSkillName(pluginName, shortName);
    if (out.has(fullName)) continue;
    const instructions = expandPluginVars(parsed.body, vars);
    const description = expandPluginVars(parsed.description || `${pluginName} skill: ${shortName}`, vars).slice(0, 2000);
    const commands = extractCommandsTable(instructions);
    out.set(fullName, {
      name: fullName,
      shortName,
      kind: 'skill',
      description,
      path: skillPath,
      instructions,
      ...(commands ? { commands } : {}),
      plugin: pluginName,
      ...(icon ? { icon } : {}),
    });
  }
}

async function collectCommandsFromDir(
  dir: string,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
  out: Map<string, PluginSkillEntry>,
) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || extname(entry.name).toLowerCase() !== '.md') continue;
    const cmdPath = join(dir, entry.name);
    const text = await readFile(cmdPath, 'utf8').catch(() => null);
    if (!text || Buffer.byteLength(text) > SKILL_BYTES) continue;
    const shortName = basename(entry.name, '.md');
    const fullName = namespacedSkillName(pluginName, shortName);
    if (out.has(fullName)) continue;
    const parsed = parseFrontmatterLoose(text);
    const instructions = expandPluginVars(parsed.body, vars);
    const description = expandPluginVars(parsed.description || `${pluginName} command: /${shortName}`, vars).slice(0, 2000);
    out.set(fullName, {
      name: fullName,
      shortName,
      kind: 'command',
      description,
      path: cmdPath,
      instructions,
      plugin: pluginName,
      ...(icon ? { icon } : {}),
    });
  }
}

function parseMcpObject(
  raw: Record<string, unknown>,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
  warnings: string[],
): PluginMcpEntry[] {
  const container = ('mcpServers' in raw && raw.mcpServers && typeof raw.mcpServers === 'object' && !Array.isArray(raw.mcpServers))
    ? raw.mcpServers as Record<string, unknown>
    : raw;
  const result: PluginMcpEntry[] = [];
  for (const [name, entryRaw] of Object.entries(container)) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) continue;
    if (!entryRaw || typeof entryRaw !== 'object' || Array.isArray(entryRaw)) continue;
    const entry = expandDeep(entryRaw as Record<string, unknown>, vars);
    if (typeof entry.url === 'string' && entry.url.trim()) {
      const headers: Record<string, string> = {};
      if (entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers)) {
        for (const [hk, hv] of Object.entries(entry.headers as Record<string, unknown>)) {
          if (typeof hv === 'string') headers[hk] = hv;
        }
      }
      try {
        new URL(entry.url);
        result.push({ name, plugin: pluginName, ...(icon ? { icon } : {}), config: { url: entry.url, headers } });
      } catch {
        warnings.push(`MCP "${name}" has invalid url: ${entry.url}`);
      }
    } else if (typeof entry.command === 'string' && entry.command.trim()) {
      const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [];
      const env: Record<string, string> = {};
      if (entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)) {
        for (const [ek, ev] of Object.entries(entry.env as Record<string, unknown>)) {
          if (typeof ev === 'string') env[ek] = ev;
        }
      }
      const cwd = typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd : undefined;
      result.push({
        name,
        plugin: pluginName,
        ...(icon ? { icon } : {}),
        config: { command: entry.command, args, env, ...(cwd ? { cwd } : {}) },
      });
    }
  }
  return result;
}

function parseLspObject(
  raw: Record<string, unknown>,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
): PluginLspEntry[] {
  const container = ('servers' in raw && raw.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers))
    ? raw.servers as Record<string, unknown>
    : raw;
  const result: PluginLspEntry[] = [];
  for (const [id, entryRaw] of Object.entries(container)) {
    if (!id || !entryRaw || typeof entryRaw !== 'object' || Array.isArray(entryRaw)) continue;
    const entry = expandDeep(entryRaw as Record<string, unknown>, vars);
    if (typeof entry.command !== 'string' || !entry.command.trim()) continue;
    const extToLang: Record<string, string> = {};
    if (entry.extensionToLanguage && typeof entry.extensionToLanguage === 'object' && !Array.isArray(entry.extensionToLanguage)) {
      for (const [ext, lang] of Object.entries(entry.extensionToLanguage as Record<string, unknown>)) {
        if (typeof lang === 'string' && ext.trim()) {
          extToLang[ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`] = lang;
        }
      }
    }
    const extensions = new Set<string>(Object.keys(extToLang));
    if (Array.isArray(entry.extensions)) {
      for (const ext of entry.extensions) {
        if (typeof ext === 'string' && ext.trim()) {
          const normalized = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
          extensions.add(normalized);
          if (!extToLang[normalized]) {
            extToLang[normalized] = typeof entry.languageId === 'string' && entry.languageId.trim() ? entry.languageId.trim() : id;
          }
        }
      }
    }
    if (extensions.size === 0) continue;
    const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [];
    const rootMarkers = Array.isArray(entry.rootMarkers) ? entry.rootMarkers.filter((m): m is string => typeof m === 'string') : [];
    result.push({
      id,
      displayName: typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : id,
      extensions: [...extensions],
      command: entry.command.trim(),
      args,
      rootMarkers,
      extensionToLanguage: extToLang,
      ...(typeof entry.installHint === 'string' && entry.installHint.trim() ? { installHint: entry.installHint.trim() } : {}),
      plugin: pluginName,
      ...(icon ? { icon } : {}),
    });
  }
  return result;
}

/**
 * Parse a Claude Code-compatible plugin directory (`.claude-plugin/plugin.json` or convention-based layout).
 */
export async function parsePluginDirectory(
  pluginDir: string,
  fallbackId: string,
  options: {
    pluginDataDir: string;
    projectDir?: string | undefined;
    userConfigValues?: Readonly<Record<string, string>> | undefined;
  },
): Promise<ParsedPlugin> {
  const warnings: string[] = [];
  const manifest =
    (await readJsonFile(join(pluginDir, '.claude-plugin', 'plugin.json'))) ??
    (await readJsonFile(join(pluginDir, '.wivyn-plugin', 'plugin.json'))) ??
    (await readJsonFile(join(pluginDir, 'plugin.json')));

  const name = typeof manifest?.name === 'string' && manifest.name.trim() ? manifest.name.trim() : fallbackId;
  const displayName = typeof manifest?.displayName === 'string' && manifest.displayName.trim() ? manifest.displayName.trim() : name;
  const version = typeof manifest?.version === 'string' && manifest.version.trim() ? manifest.version.trim() : undefined;
  const description = typeof manifest?.description === 'string' ? manifest.description.trim().slice(0, 2000) : '';
  const author = formatAuthor(manifest?.author);
  const homepage = typeof manifest?.homepage === 'string' && manifest.homepage.trim()
    ? manifest.homepage.trim()
    : (typeof manifest?.repository === 'string' && manifest.repository.trim() ? manifest.repository.trim() : undefined);

  const savedConfig = options.userConfigValues ?? {};
  const userConfig = parseUserConfigSchema(manifest?.userConfig, savedConfig);
  const effectiveConfig: Record<string, string> = {};
  for (const field of userConfig) {
    if (savedConfig[field.key]) effectiveConfig[field.key] = savedConfig[field.key]!;
    else if (field.defaultValue !== undefined) effectiveConfig[field.key] = field.defaultValue;
  }
  for (const [k, v] of Object.entries(savedConfig)) {
    if (v && !(k in effectiveConfig)) effectiveConfig[k] = v;
  }

  const vars: PluginVarMap = {
    pluginRoot: pluginDir,
    pluginData: options.pluginDataDir,
    projectDir: options.projectDir,
    userConfig: effectiveConfig,
  };

  const manifestIcons = Array.isArray(manifest?.icons) ? manifest.icons as McpProtocolIcon[] : undefined;
  const icon = await resolveLocalPluginIcon(
    pluginDir,
    typeof manifest?.icon === 'string' ? manifest.icon : undefined,
    manifestIcons,
  );

  // 1. Skills & Commands
  const skillMap = new Map<string, PluginSkillEntry>();
  const defaultSkillsDir = join(pluginDir, 'skills');
  await collectSkillsFromDir(defaultSkillsDir, name, icon, vars, skillMap);

  const extraSkills = Array.isArray(manifest?.skills)
    ? manifest.skills.filter((p): p is string => typeof p === 'string')
    : (typeof manifest?.skills === 'string' ? [manifest.skills] : []);
  for (const rel of extraSkills) {
    const abs = resolve(pluginDir, rel);
    if (!isInsideDir(pluginDir, abs)) {
      warnings.push(`Ignored skill path outside plugin root: ${rel}`);
      continue;
    }
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) {
      const directSkill = join(abs, 'SKILL.md');
      if (await stat(directSkill).then(s => s.isFile()).catch(() => false)) {
        await collectSkillsFromDir(dirname(abs), name, icon, vars, skillMap);
      } else {
        await collectSkillsFromDir(abs, name, icon, vars, skillMap);
      }
    }
  }

  // Root SKILL.md fallback when no skills/ directory exists
  if (skillMap.size === 0 && extraSkills.length === 0) {
    const rootSkillPath = join(pluginDir, 'SKILL.md');
    const text = await readFile(rootSkillPath, 'utf8').catch(() => null);
    if (text && Buffer.byteLength(text) <= SKILL_BYTES) {
      const parsed = parseFrontmatterLoose(text);
      const shortName = parsed.name || name;
      const fullName = namespacedSkillName(name, shortName);
      const instructions = expandPluginVars(parsed.body, vars);
      skillMap.set(fullName, {
        name: fullName,
        shortName,
        kind: 'skill',
        description: expandPluginVars(parsed.description || description || `${name} skill`, vars).slice(0, 2000),
        path: rootSkillPath,
        instructions,
        commands: extractCommandsTable(instructions),
        plugin: name,
        ...(icon ? { icon } : {}),
      });
    }
  }

  // Commands directory (`commands/*.md`)
  await collectCommandsFromDir(join(pluginDir, 'commands'), name, icon, vars, skillMap);
  if (manifest?.commands && typeof manifest.commands === 'object' && !Array.isArray(manifest.commands)) {
    for (const [cmdName, cmdDef] of Object.entries(manifest.commands as Record<string, unknown>)) {
      if (!cmdDef || typeof cmdDef !== 'object') continue;
      const obj = cmdDef as Record<string, unknown>;
      const fullName = namespacedSkillName(name, cmdName);
      if (skillMap.has(fullName)) continue;
      if (typeof obj.content === 'string') {
        const instructions = expandPluginVars(obj.content, vars);
        skillMap.set(fullName, {
          name: fullName,
          shortName: cmdName,
          kind: 'command',
          description: expandPluginVars(typeof obj.description === 'string' ? obj.description : `${name} command`, vars).slice(0, 2000),
          path: join(pluginDir, '.claude-plugin', 'plugin.json'),
          instructions,
          plugin: name,
          ...(icon ? { icon } : {}),
        });
      } else if (typeof obj.source === 'string') {
        const abs = resolve(pluginDir, obj.source);
        if (isInsideDir(pluginDir, abs)) {
          const text = await readFile(abs, 'utf8').catch(() => null);
          if (text && Buffer.byteLength(text) <= SKILL_BYTES) {
            const parsed = parseFrontmatterLoose(text);
            skillMap.set(fullName, {
              name: fullName,
              shortName: cmdName,
              kind: 'command',
              description: expandPluginVars(
                typeof obj.description === 'string' ? obj.description : (parsed.description || `${name} command`),
                vars,
              ).slice(0, 2000),
              path: abs,
              instructions: expandPluginVars(parsed.body, vars),
              plugin: name,
              ...(icon ? { icon } : {}),
            });
          }
        }
      }
    }
  }

  // 2. MCP Servers (`.mcp.json` + manifest `mcpServers`)
  const mcpMap = new Map<string, PluginMcpEntry>();
  const defaultMcp = await readJsonFile(join(pluginDir, '.mcp.json'));
  if (defaultMcp) {
    for (const entry of parseMcpObject(defaultMcp, name, icon, vars, warnings)) mcpMap.set(entry.name, entry);
  }
  if (typeof manifest?.mcpServers === 'string') {
    const abs = resolve(pluginDir, manifest.mcpServers);
    if (isInsideDir(pluginDir, abs)) {
      const json = await readJsonFile(abs);
      if (json) for (const entry of parseMcpObject(json, name, icon, vars, warnings)) mcpMap.set(entry.name, entry);
    }
  } else if (manifest?.mcpServers && typeof manifest.mcpServers === 'object' && !Array.isArray(manifest.mcpServers)) {
    for (const entry of parseMcpObject(manifest.mcpServers as Record<string, unknown>, name, icon, vars, warnings)) {
      mcpMap.set(entry.name, entry);
    }
  }

  // 3. LSP Servers (`.lsp.json` + manifest `lspServers`)
  const lspMap = new Map<string, PluginLspEntry>();
  const defaultLsp = await readJsonFile(join(pluginDir, '.lsp.json'));
  if (defaultLsp) {
    for (const entry of parseLspObject(defaultLsp, name, icon, vars)) lspMap.set(entry.id, entry);
  }
  if (typeof manifest?.lspServers === 'string') {
    const abs = resolve(pluginDir, manifest.lspServers);
    if (isInsideDir(pluginDir, abs)) {
      const json = await readJsonFile(abs);
      if (json) for (const entry of parseLspObject(json, name, icon, vars)) lspMap.set(entry.id, entry);
    }
  } else if (manifest?.lspServers && typeof manifest.lspServers === 'object' && !Array.isArray(manifest.lspServers)) {
    for (const entry of parseLspObject(manifest.lspServers as Record<string, unknown>, name, icon, vars)) {
      lspMap.set(entry.id, entry);
    }
  }

  // Warn about unsupported Phase B components if present (transparently, without failing load)
  const [hasHooks, hasAgents] = await Promise.all([
    stat(join(pluginDir, 'hooks', 'hooks.json')).then(s => s.isFile()).catch(() => false),
    stat(join(pluginDir, 'agents')).then(s => s.isDirectory()).catch(() => false),
  ]);
  if (hasHooks) warnings.push('包含 hooks/hooks.json（当前版本暂不执行插件 Hooks）');
  if (hasAgents) warnings.push('包含 agents/ 定义（当前版本暂不加载插件自定义 Subagents）');

  return {
    name,
    displayName,
    version,
    description,
    author,
    homepage,
    icon,
    skills: [...skillMap.values()],
    mcpServers: [...mcpMap.values()],
    lspServers: [...lspMap.values()],
    userConfig,
    warnings,
  };
}
