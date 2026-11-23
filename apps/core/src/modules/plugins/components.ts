import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseMetadata } from '../../runtime/skill-metadata.js';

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
    | {
        readonly command: string;
        readonly args: string[];
        readonly env: Record<string, string>;
        readonly cwd?: string | undefined;
      }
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

export const SKILL_BYTES = 131_072;

export function sanitizePluginDataSlug(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function expandPluginVars(text: string, vars: PluginVarMap): string {
  return text.replace(
    /\$\{(CLAUDE_PLUGIN_ROOT|WIVYN_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|WIVYN_PLUGIN_DATA|CLAUDE_PROJECT_DIR|WIVYN_PROJECT_DIR|user_config\.([a-zA-Z0-9_-]+))\}/g,
    (match, key: string, cfgKey?: string) => {
      if (key === 'CLAUDE_PLUGIN_ROOT' || key === 'WIVYN_PLUGIN_ROOT') return vars.pluginRoot;
      if (key === 'CLAUDE_PLUGIN_DATA' || key === 'WIVYN_PLUGIN_DATA') return vars.pluginData;
      if (key === 'CLAUDE_PROJECT_DIR' || key === 'WIVYN_PROJECT_DIR') {
        return vars.projectDir ?? vars.pluginRoot;
      }
      if (cfgKey) return vars.userConfig?.[cfgKey] ?? '';
      return match;
    },
  );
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

export function extractCommandsTable(instructions: string): string[] | undefined {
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

export function parseFrontmatterLoose(raw: string): {
  name?: string;
  description?: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    const firstLine =
      normalized
        .split('\n')
        .map(l => l.trim())
        .find(l => l && !l.startsWith('#')) ?? '';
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
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill'
  );
}

export function namespacedSkillName(pluginName: string, shortName: string): string {
  const p = normalizeSkillSlug(pluginName);
  const s = normalizeSkillSlug(shortName);
  return s === p ? p : `${p}:${s}`;
}

export async function collectSkillsFromDir(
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
    const description = expandPluginVars(
      parsed.description || `${pluginName} skill: ${shortName}`,
      vars,
    ).slice(0, 2000);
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

export async function collectCommandsFromDir(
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
    const description = expandPluginVars(
      parsed.description || `${pluginName} command: /${shortName}`,
      vars,
    ).slice(0, 2000);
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

export function parseMcpObject(
  raw: Record<string, unknown>,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
  warnings: string[],
): PluginMcpEntry[] {
  const container =
    'mcpServers' in raw &&
    raw.mcpServers &&
    typeof raw.mcpServers === 'object' &&
    !Array.isArray(raw.mcpServers)
      ? (raw.mcpServers as Record<string, unknown>)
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
        result.push({
          name,
          plugin: pluginName,
          ...(icon ? { icon } : {}),
          config: { url: entry.url, headers },
        });
      } catch {
        warnings.push(`MCP "${name}" has invalid url: ${entry.url}`);
      }
    } else if (typeof entry.command === 'string' && entry.command.trim()) {
      const args = Array.isArray(entry.args)
        ? entry.args.filter((a): a is string => typeof a === 'string')
        : [];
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

export function parseLspObject(
  raw: Record<string, unknown>,
  pluginName: string,
  icon: string | undefined,
  vars: PluginVarMap,
): PluginLspEntry[] {
  const container =
    'servers' in raw && raw.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers)
      ? (raw.servers as Record<string, unknown>)
      : raw;
  const result: PluginLspEntry[] = [];
  for (const [id, entryRaw] of Object.entries(container)) {
    if (!id || !entryRaw || typeof entryRaw !== 'object' || Array.isArray(entryRaw)) continue;
    const entry = expandDeep(entryRaw as Record<string, unknown>, vars);
    if (typeof entry.command !== 'string' || !entry.command.trim()) continue;
    const extToLang: Record<string, string> = {};
    if (
      entry.extensionToLanguage &&
      typeof entry.extensionToLanguage === 'object' &&
      !Array.isArray(entry.extensionToLanguage)
    ) {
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
            extToLang[normalized] =
              typeof entry.languageId === 'string' && entry.languageId.trim() ? entry.languageId.trim() : id;
          }
        }
      }
    }
    if (extensions.size === 0) continue;
    const args = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === 'string')
      : [];
    const rootMarkers = Array.isArray(entry.rootMarkers)
      ? entry.rootMarkers.filter((m): m is string => typeof m === 'string')
      : [];
    result.push({
      id,
      displayName:
        typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : id,
      extensions: [...extensions],
      command: entry.command.trim(),
      args,
      rootMarkers,
      extensionToLanguage: extToLang,
      ...(typeof entry.installHint === 'string' && entry.installHint.trim()
        ? { installHint: entry.installHint.trim() }
        : {}),
      plugin: pluginName,
      ...(icon ? { icon } : {}),
    });
  }
  return result;
}
