import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, rm, stat, symlink, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  ClaudePluginCandidateSchema,
  ModuleError,
  PluginInfoSchema,
  plugins,
  serve,
  type ClaudePluginCandidate,
  type PluginInfo,
  type PluginSource,
} from '@wivyn/protocol';
import { atomicWriteFile } from '../../runtime/atomic-file.js';
import { cacheRemoteIcon, resolveDomainIcon } from '../../runtime/brand-icons.js';
import { defineModule } from '../../runtime/module.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import {
  parsePluginDirectory,
  sanitizePluginDataSlug,
  type ParsedPlugin,
  type PluginHookEntry,
  type PluginLspEntry,
  type PluginMcpEntry,
  type PluginSkillEntry,
} from './manifest.js';

export type { PluginHookEntry } from './manifest.js';

const execFileAsync = promisify(execFile);

type StoredPluginRecord = {
  enabled: boolean;
  installedAt: string;
  source: PluginSource;
  userConfig?: Record<string, string>;
};

type PluginsStateFile = {
  plugins: Record<string, StoredPluginRecord>;
};

export type PluginsApi = {
  getEnabledSkills(cwd?: string): Promise<readonly PluginSkillEntry[]>;
  getEnabledMcpServers(): Promise<readonly PluginMcpEntry[]>;
  getEnabledLspSpecs(): Promise<readonly PluginLspEntry[]>;
  getEnabledHooks(cwd?: string): Promise<readonly PluginHookEntry[]>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    plugins: PluginsApi;
  }
}

function expandTilde(raw: string): string {
  if (raw === '~') return homedir();
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2));
  return raw;
}

function sanitizePluginId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned || !/^[a-zA-Z0-9]/.test(cleaned)) return `plugin-${randomUUID().slice(0, 8)}`;
  return cleaned.slice(0, 100);
}

function normalizeGitUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^github:([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)$/.test(trimmed)) {
    const repo = trimmed.slice('github:'.length).replace(/\.git$/, '');
    return `https://github.com/${repo}.git`;
  }
  if (/^(https?:\/\/|git@|ssh:\/\/)/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function inferIdFromGitUrl(url: string): string {
  const last = url.replace(/\/+$/, '').split(/[/:]/).pop() ?? 'plugin';
  return sanitizePluginId(last.replace(/\.git$/i, ''));
}

async function readState(statePath: string): Promise<PluginsStateFile> {
  try {
    const raw = JSON.parse(await readFile(statePath, 'utf8'));
    if (
      raw &&
      typeof raw === 'object' &&
      raw.plugins &&
      typeof raw.plugins === 'object' &&
      !Array.isArray(raw.plugins)
    ) {
      return raw as PluginsStateFile;
    }
  } catch {
    /* default empty */
  }
  return { plugins: {} };
}

async function writeState(statePath: string, state: PluginsStateFile): Promise<void> {
  await atomicWriteFile(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/**
 * Plugins: declarative Claude Code-compatible capability bundles under `~/.wivyn/plugins/`.
 * Isolated from `~/.claude/plugins/` by default, with read-only candidate discovery for one-click import.
 */
export default defineModule(async ctx => {
  const { home } = ctx;
  const pluginsRoot = join(home, 'plugins');
  const pluginDataRoot = join(home, 'plugin-data');
  const statePath = join(home, 'plugins.json');
  await mkdir(pluginsRoot, { recursive: true, mode: 0o700 });

  const serialize = createSerialQueue();
  let stopped = false;
  const resolvedRemoteIcons = new Map<string, string>();
  const pendingIconFetches = new Set<string>();

  function scheduleIconFetch(pluginId: string, parsed: ParsedPlugin): void {
    if (stopped || pendingIconFetches.has(pluginId)) return;
    const remoteIconUrl =
      parsed.icon && (parsed.icon.startsWith('https://') || parsed.icon.startsWith('http://'))
        ? parsed.icon
        : undefined;
    const remoteMcpUrl = parsed.mcpServers.find(m => 'url' in m.config)?.config;
    const domainUrl =
      (remoteMcpUrl && 'url' in remoteMcpUrl ? remoteMcpUrl.url : undefined) ?? parsed.homepage;
    if (!remoteIconUrl && !domainUrl) return;
    if (resolvedRemoteIcons.has(pluginId)) return;

    pendingIconFetches.add(pluginId);
    void (async () => {
      try {
        const cached = remoteIconUrl
          ? await cacheRemoteIcon(home, remoteIconUrl)
          : domainUrl
            ? await resolveDomainIcon(home, domainUrl)
            : null;
        if (cached && !stopped) {
          resolvedRemoteIcons.set(pluginId, cached);
          ctx.emit('changed', {});
        }
      } finally {
        pendingIconFetches.delete(pluginId);
      }
    })();
  }

  async function scanInstalled(options?: {
    cwd?: string | undefined;
    onlyEnabled?: boolean;
  }): Promise<Array<{ id: string; dir: string; record: StoredPluginRecord; parsed: ParsedPlugin }>> {
    const state = await readState(statePath);
    const entries = await readdir(pluginsRoot, { withFileTypes: true }).catch(() => []);
    const results: Array<{ id: string; dir: string; record: StoredPluginRecord; parsed: ParsedPlugin }> = [];

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const dir = join(pluginsRoot, entry.name);
      const info = await stat(dir).catch(() => null);
      if (!info?.isDirectory()) continue;

      const id = entry.name;
      const record: StoredPluginRecord = state.plugins[id] ?? {
        enabled: true,
        installedAt: info.mtime.toISOString(),
        source: { kind: 'local', location: dir },
      };
      if (options?.onlyEnabled && !record.enabled) continue;

      const pluginDataDir = join(pluginDataRoot, sanitizePluginDataSlug(id));
      const parsed = await parsePluginDirectory(dir, id, {
        pluginDataDir,
        projectDir: options?.cwd,
        userConfigValues: record.userConfig,
      });

      const effectiveIcon = resolvedRemoteIcons.get(id) ?? parsed.icon;
      if (!effectiveIcon || effectiveIcon.startsWith('http://') || effectiveIcon.startsWith('https://')) {
        scheduleIconFetch(id, parsed);
      }

      const withResolvedIcon: ParsedPlugin =
        effectiveIcon && effectiveIcon !== parsed.icon
          ? {
              ...parsed,
              icon: effectiveIcon,
              skills: parsed.skills.map(s => ({ ...s, icon: s.icon ?? effectiveIcon })),
              mcpServers: parsed.mcpServers.map(m => ({ ...m, icon: m.icon ?? effectiveIcon })),
              lspServers: parsed.lspServers.map(l => ({ ...l, icon: l.icon ?? effectiveIcon })),
            }
          : parsed;

      results.push({ id, dir, record, parsed: withResolvedIcon });
    }
    return results;
  }

  function toPluginInfo(item: {
    id: string;
    dir: string;
    record: StoredPluginRecord;
    parsed: ParsedPlugin;
  }): PluginInfo {
    const { id, dir, record, parsed } = item;
    const skillsList = parsed.skills.filter(s => s.kind === 'skill').map(s => s.name);
    const commandsList = parsed.skills.filter(s => s.kind === 'command').map(s => s.name);
    return PluginInfoSchema.parse({
      id,
      name: parsed.name,
      displayName: parsed.displayName,
      ...(parsed.version ? { version: parsed.version } : {}),
      description: parsed.description,
      ...(parsed.author ? { author: parsed.author } : {}),
      ...(parsed.homepage ? { homepage: parsed.homepage } : {}),
      ...(parsed.icon ? { icon: parsed.icon } : {}),
      enabled: record.enabled,
      path: dir,
      source: record.source,
      installedAt: record.installedAt,
      components: {
        skills: skillsList,
        commands: commandsList,
        mcpServers: parsed.mcpServers.map(m => m.name),
        lspServers: parsed.lspServers.map(l => l.id),
      },
      userConfig: [...parsed.userConfig],
      warnings: [...parsed.warnings],
    });
  }

  async function notifyDownstream(): Promise<void> {
    if (ctx.has('mcp')) {
      await ctx
        .use('mcp')
        .sync()
        .catch(() => {});
    }
    if (ctx.has('tools')) {
      ctx.use('tools')?.refreshLsp?.();
    }
    if (ctx.has('hooks')) {
      const hooksApi = ctx.use('hooks') as { reload?: () => Promise<unknown> } | undefined;
      await hooksApi?.reload?.().catch(() => {});
    }
    ctx.emit('changed', {});
  }

  async function list(): Promise<PluginInfo[]> {
    const items = await scanInstalled();
    return items.map(toPluginInfo);
  }

  async function claudeCandidates(): Promise<ClaudePluginCandidate[]> {
    const installedPath = join(homedir(), '.claude', 'plugins', 'installed_plugins.json');
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(installedPath, 'utf8'));
    } catch {
      return [];
    }
    if (!raw || typeof raw !== 'object' || !('plugins' in raw)) return [];
    const pluginMap = (raw as { plugins?: unknown }).plugins;
    if (!pluginMap || typeof pluginMap !== 'object' || Array.isArray(pluginMap)) return [];

    const existing = await scanInstalled();
    const importedPaths = new Set(existing.map(item => resolve(item.record.source.location)));
    const importedIds = new Set(existing.map(item => item.id));

    const candidates: ClaudePluginCandidate[] = [];
    for (const [key, entries] of Object.entries(pluginMap as Record<string, unknown>)) {
      if (!Array.isArray(entries) || entries.length === 0) continue;
      const latest = entries[0] as Record<string, unknown>;
      const installPath = typeof latest?.installPath === 'string' ? latest.installPath : '';
      if (!installPath) continue;
      const dirInfo = await stat(installPath).catch(() => null);
      if (!dirInfo?.isDirectory()) continue;

      const shortId = sanitizePluginId(key.split('@')[0] || basename(installPath));
      const parsed = await parsePluginDirectory(installPath, shortId, {
        pluginDataDir: join(pluginDataRoot, sanitizePluginDataSlug(shortId)),
      });
      const alreadyImported = importedIds.has(shortId) || importedPaths.has(resolve(installPath));
      candidates.push(
        ClaudePluginCandidateSchema.parse({
          id: key,
          name: parsed.name,
          displayName: parsed.displayName,
          ...(parsed.version
            ? { version: parsed.version }
            : typeof latest.version === 'string'
              ? { version: latest.version }
              : {}),
          description: parsed.description,
          installPath,
          ...(parsed.icon ? { icon: parsed.icon } : {}),
          alreadyImported,
        }),
      );
    }
    return candidates.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async function install(input: {
    source: string;
    kind?: 'local' | 'git' | 'claude' | undefined;
    mode?: 'copy' | 'symlink' | undefined;
    id?: string | undefined;
  }): Promise<PluginInfo> {
    return serialize(async () => {
      const rawSource = input.source.trim();
      const gitUrl = normalizeGitUrl(rawSource);
      const isGit = input.kind === 'git' || Boolean(gitUrl);
      const mode = input.mode ?? 'copy';

      let id: string;
      let targetDir: string;
      let sourceRecord: PluginSource;

      if (isGit) {
        const cloneUrl = gitUrl ?? rawSource;
        id = sanitizePluginId(input.id ?? inferIdFromGitUrl(cloneUrl));
        targetDir = join(pluginsRoot, id);
        if (await lstat(targetDir).catch(() => null)) {
          throw new ModuleError('plugin_already_exists');
        }
        try {
          await execFileAsync('git', ['clone', '--depth', '1', cloneUrl, targetDir], { timeout: 60_000 });
        } catch {
          await rm(targetDir, { recursive: true, force: true }).catch(() => {});
          throw new ModuleError('plugin_install_failed');
        }
        sourceRecord = { kind: 'git', location: cloneUrl, mode: 'copy' };
      } else {
        const absSource = resolve(expandTilde(rawSource));
        const srcInfo = await stat(absSource).catch(() => null);
        if (!srcInfo?.isDirectory()) {
          throw new ModuleError('plugin_source_not_found');
        }
        const preview = await parsePluginDirectory(absSource, basename(absSource), {
          pluginDataDir: join(pluginDataRoot, 'preview'),
        });
        id = sanitizePluginId(input.id ?? preview.name);
        targetDir = join(pluginsRoot, id);
        if (await lstat(targetDir).catch(() => null)) {
          throw new ModuleError('plugin_already_exists');
        }
        if (mode === 'symlink') {
          await symlink(absSource, targetDir, 'dir');
        } else {
          await cp(absSource, targetDir, { recursive: true, dereference: true });
        }
        const inferredKind = input.kind ?? (absSource.includes('/.claude/plugins/') ? 'claude' : 'local');
        sourceRecord = { kind: inferredKind, location: absSource, mode };
      }

      const state = await readState(statePath);
      state.plugins[id] = {
        enabled: true,
        installedAt: new Date(ctx.now()).toISOString(),
        source: sourceRecord,
        userConfig: state.plugins[id]?.userConfig ?? {},
      };
      await writeState(statePath, state);
      await notifyDownstream();

      const items = await scanInstalled();
      const installed = items.find(item => item.id === id);
      if (!installed) throw new ModuleError('plugin_install_failed');
      return toPluginInfo(installed);
    });
  }

  async function setEnabled(id: string, enabled: boolean): Promise<PluginInfo> {
    return serialize(async () => {
      const targetDir = join(pluginsRoot, id);
      if (!(await stat(targetDir).catch(() => null))?.isDirectory()) {
        throw new ModuleError('unknown_plugin');
      }
      const state = await readState(statePath);
      const existing = state.plugins[id];
      state.plugins[id] = {
        enabled,
        installedAt: existing?.installedAt ?? new Date(ctx.now()).toISOString(),
        source: existing?.source ?? { kind: 'local', location: targetDir },
        ...(existing?.userConfig ? { userConfig: existing.userConfig } : {}),
      };
      await writeState(statePath, state);
      await notifyDownstream();

      const items = await scanInstalled();
      const updated = items.find(item => item.id === id);
      if (!updated) throw new ModuleError('unknown_plugin');
      return toPluginInfo(updated);
    });
  }

  async function updateConfig(id: string, values: Record<string, string>): Promise<PluginInfo> {
    return serialize(async () => {
      const targetDir = join(pluginsRoot, id);
      if (!(await stat(targetDir).catch(() => null))?.isDirectory()) {
        throw new ModuleError('unknown_plugin');
      }
      const state = await readState(statePath);
      const existing = state.plugins[id] ?? {
        enabled: true,
        installedAt: new Date(ctx.now()).toISOString(),
        source: { kind: 'local', location: targetDir },
      };
      const nextConfig: Record<string, string> = { ...(existing.userConfig ?? {}) };
      for (const [key, val] of Object.entries(values)) {
        if (val === '') delete nextConfig[key];
        else nextConfig[key] = val;
      }
      state.plugins[id] = { ...existing, userConfig: nextConfig };
      await writeState(statePath, state);
      if (state.plugins[id].enabled) {
        await notifyDownstream();
      } else {
        ctx.emit('changed', {});
      }

      const items = await scanInstalled();
      const updated = items.find(item => item.id === id);
      if (!updated) throw new ModuleError('unknown_plugin');
      return toPluginInfo(updated);
    });
  }

  async function remove(id: string): Promise<{ removed: boolean }> {
    return serialize(async () => {
      const targetDir = join(pluginsRoot, id);
      const linkInfo = await lstat(targetDir).catch(() => null);
      const state = await readState(statePath);
      const hadState = id in state.plugins;
      if (!linkInfo && !hadState) {
        return { removed: false };
      }

      delete state.plugins[id];
      await writeState(statePath, state);
      resolvedRemoteIcons.delete(id);

      if (linkInfo) {
        if (linkInfo.isSymbolicLink()) await unlink(targetDir);
        else await rm(targetDir, { recursive: true, force: true });
      }

      await notifyDownstream();
      return { removed: true };
    });
  }

  const api: PluginsApi = {
    async getEnabledSkills(cwd?: string) {
      const items = await scanInstalled({ cwd, onlyEnabled: true });
      return items.flatMap(item => item.parsed.skills);
    },
    async getEnabledMcpServers() {
      const items = await scanInstalled({ onlyEnabled: true });
      return items.flatMap(item => item.parsed.mcpServers);
    },
    async getEnabledLspSpecs() {
      const items = await scanInstalled({ onlyEnabled: true });
      return items.flatMap(item => item.parsed.lspServers);
    },
    async getEnabledHooks(cwd?: string) {
      const items = await scanInstalled({ cwd, onlyEnabled: true });
      return items.flatMap(item => item.parsed.hooks);
    },
  };

  return {
    name: 'plugins',
    description: `Claude Code-compatible declarative plugins under ${pluginsRoot}.`,
    api,
    methods: serve(plugins, {
      list: () => list(),
      claudeCandidates: () => claudeCandidates(),
      install: input => install(input),
      setEnabled: ({ id, enabled }) => setEnabled(id, enabled),
      updateConfig: ({ id, values }) => updateConfig(id, values),
      remove: ({ id }) => remove(id),
    }),
    stop() {
      stopped = true;
    },
  };
});
