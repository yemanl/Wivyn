import { readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import type { PluginUserConfigField } from '@wivyn/protocol';
import { type McpProtocolIcon, resolveLocalPluginIcon } from '../../runtime/brand-icons.js';
import {
  collectCommandsFromDir,
  collectSkillsFromDir,
  expandPluginVars,
  extractCommandsTable,
  namespacedSkillName,
  parseFrontmatterLoose,
  parseLspObject,
  parseMcpObject,
  type PluginLspEntry,
  type PluginMcpEntry,
  type PluginSkillEntry,
  type PluginVarMap,
  SKILL_BYTES,
  sanitizePluginDataSlug,
} from './components.js';
import { parsePluginHooksPayload, type PluginHookEntry, type PluginHookEvent } from './hooks.js';

export {
  expandPluginVars,
  sanitizePluginDataSlug,
  type PluginHookEntry,
  type PluginHookEvent,
  type PluginLspEntry,
  type PluginMcpEntry,
  type PluginSkillEntry,
  type PluginVarMap,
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
  readonly hooks: readonly PluginHookEntry[];
  readonly userConfig: readonly PluginUserConfigField[];
  readonly warnings: readonly string[];
};

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith('..') && !rel.includes('\0'));
}

async function readJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function formatAuthor(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 200);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim().slice(0, 200);
  }
  return undefined;
}

function parseUserConfigSchema(
  raw: unknown,
  savedValues: Readonly<Record<string, string>>,
): PluginUserConfigField[] {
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
      ...(typeof obj.description === 'string' && obj.description.trim()
        ? { description: obj.description.trim().slice(0, 1000) }
        : {}),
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
  const displayName =
    typeof manifest?.displayName === 'string' && manifest.displayName.trim()
      ? manifest.displayName.trim()
      : name;
  const version =
    typeof manifest?.version === 'string' && manifest.version.trim() ? manifest.version.trim() : undefined;
  const description =
    typeof manifest?.description === 'string' ? manifest.description.trim().slice(0, 2000) : '';
  const author = formatAuthor(manifest?.author);
  const homepage =
    typeof manifest?.homepage === 'string' && manifest.homepage.trim()
      ? manifest.homepage.trim()
      : typeof manifest?.repository === 'string' && manifest.repository.trim()
        ? manifest.repository.trim()
        : undefined;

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

  const manifestIcons = Array.isArray(manifest?.icons) ? (manifest.icons as McpProtocolIcon[]) : undefined;
  const icon = await resolveLocalPluginIcon(
    pluginDir,
    typeof manifest?.icon === 'string' ? manifest.icon : undefined,
    manifestIcons,
  );

  // 1. Skills & Commands
  const skillMap = new Map<string, PluginSkillEntry>();
  await collectSkillsFromDir(join(pluginDir, 'skills'), name, icon, vars, skillMap);

  const extraSkills = Array.isArray(manifest?.skills)
    ? manifest.skills.filter((p): p is string => typeof p === 'string')
    : typeof manifest?.skills === 'string'
      ? [manifest.skills]
      : [];
  for (const rel of extraSkills) {
    const abs = resolve(pluginDir, rel);
    if (!isInsideDir(pluginDir, abs)) {
      warnings.push(`Ignored skill path outside plugin root: ${rel}`);
      continue;
    }
    const info = await stat(abs).catch(() => null);
    if (info?.isDirectory()) {
      const directSkill = join(abs, 'SKILL.md');
      if (
        await stat(directSkill)
          .then(s => s.isFile())
          .catch(() => false)
      ) {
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
        description: expandPluginVars(parsed.description || description || `${name} skill`, vars).slice(
          0,
          2000,
        ),
        path: rootSkillPath,
        instructions,
        commands: extractCommandsTable(instructions),
        plugin: name,
        ...(icon ? { icon } : {}),
      });
    }
  }

  // Commands directory (`commands/*.md`) and inline manifest commands
  await collectCommandsFromDir(join(pluginDir, 'commands'), name, icon, vars, skillMap);
  if (manifest?.commands && typeof manifest.commands === 'object' && !Array.isArray(manifest.commands)) {
    for (const [cmdName, cmdDef] of Object.entries(manifest.commands as Record<string, unknown>)) {
      if (!cmdDef || typeof cmdDef !== 'object') continue;
      const obj = cmdDef as Record<string, unknown>;
      const fullName = namespacedSkillName(name, cmdName);
      if (skillMap.has(fullName)) continue;
      if (typeof obj.content === 'string') {
        skillMap.set(fullName, {
          name: fullName,
          shortName: cmdName,
          kind: 'command',
          description: expandPluginVars(
            typeof obj.description === 'string' ? obj.description : `${name} command`,
            vars,
          ).slice(0, 2000),
          path: join(pluginDir, '.claude-plugin', 'plugin.json'),
          instructions: expandPluginVars(obj.content, vars),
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
                typeof obj.description === 'string'
                  ? obj.description
                  : parsed.description || `${name} command`,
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
      if (json) {
        for (const entry of parseMcpObject(json, name, icon, vars, warnings)) mcpMap.set(entry.name, entry);
      }
    }
  } else if (
    manifest?.mcpServers &&
    typeof manifest.mcpServers === 'object' &&
    !Array.isArray(manifest.mcpServers)
  ) {
    for (const entry of parseMcpObject(
      manifest.mcpServers as Record<string, unknown>,
      name,
      icon,
      vars,
      warnings,
    )) {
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
  } else if (
    manifest?.lspServers &&
    typeof manifest.lspServers === 'object' &&
    !Array.isArray(manifest.lspServers)
  ) {
    for (const entry of parseLspObject(manifest.lspServers as Record<string, unknown>, name, icon, vars)) {
      lspMap.set(entry.id, entry);
    }
  }

  // 4. Hooks (`hooks/hooks.json` + manifest `hooks`)
  const hooks: PluginHookEntry[] = [];
  const loadedHookFiles = new Set<string>();
  const loadHooksFile = async (absPath: string) => {
    const resolvedPath = resolve(absPath);
    if (loadedHookFiles.has(resolvedPath) || !isInsideDir(pluginDir, resolvedPath)) return;
    loadedHookFiles.add(resolvedPath);
    let json: unknown;
    try {
      json = JSON.parse(await readFile(resolvedPath, 'utf8'));
    } catch {
      return;
    }
    hooks.push(
      ...parsePluginHooksPayload(
        json,
        { plugin: name, pluginDisplayName: displayName, pluginRoot: pluginDir, sourceFile: resolvedPath },
        vars,
      ),
    );
  };

  await loadHooksFile(join(pluginDir, 'hooks', 'hooks.json'));
  if (typeof manifest?.hooks === 'string') {
    await loadHooksFile(resolve(pluginDir, manifest.hooks));
  } else if (Array.isArray(manifest?.hooks)) {
    const inlineItems: unknown[] = [];
    for (const item of manifest.hooks) {
      if (typeof item === 'string') {
        await loadHooksFile(resolve(pluginDir, item));
      } else {
        inlineItems.push(item);
      }
    }
    if (inlineItems.length > 0) {
      hooks.push(
        ...parsePluginHooksPayload(
          inlineItems,
          {
            plugin: name,
            pluginDisplayName: displayName,
            pluginRoot: pluginDir,
            sourceFile: join(pluginDir, '.claude-plugin', 'plugin.json'),
          },
          vars,
        ),
      );
    }
  } else if (manifest?.hooks && typeof manifest.hooks === 'object') {
    hooks.push(
      ...parsePluginHooksPayload(
        manifest.hooks,
        {
          plugin: name,
          pluginDisplayName: displayName,
          pluginRoot: pluginDir,
          sourceFile: join(pluginDir, '.claude-plugin', 'plugin.json'),
        },
        vars,
      ),
    );
  }

  // Warn about unsupported Phase B components if present (transparently, without failing load)
  const hasAgents = await stat(join(pluginDir, 'agents'))
    .then(s => s.isDirectory())
    .catch(() => false);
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
    hooks,
    userConfig,
    warnings,
  };
}
