import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LspActiveInstance, LspOverview, LspServerStatus } from '@wivyn/protocol';
import { systemNow } from '../../runtime/clock.js';
import { LspClient, type LspDiagnostic } from './lsp-client.js';

export type ServerSpec = {
  readonly id: string;
  readonly displayName: string;
  readonly extensions: readonly string[];
  readonly binaries: readonly string[];
  readonly args: readonly string[];
  readonly rootMarkers: readonly string[];
  readonly installHint?: string | undefined;
  readonly plugin?: string | undefined;
  readonly icon?: string | undefined;
  readonly languageId: (ext: string) => string;
};

type CustomServerConfig = {
  disabled?: boolean;
  displayName?: string;
  extensions?: string[];
  command?: string;
  args?: string[];
  rootMarkers?: string[];
  languageId?: string;
  installHint?: string;
};

type LspConfigFile = {
  servers?: Record<string, CustomServerConfig>;
};

const HOME = homedir();

export const DEFAULT_SERVER_SPECS: readonly ServerSpec[] = [
  {
    id: 'typescript',
    displayName: 'TypeScript/JavaScript',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    binaries: [
      'typescript-language-server',
      '/opt/homebrew/bin/typescript-language-server',
      '/usr/local/bin/typescript-language-server',
    ],
    args: ['--stdio'],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    installHint: 'npm install -g typescript-language-server typescript',
    languageId(ext) {
      if (ext === '.tsx') return 'typescriptreact';
      if (ext === '.jsx') return 'javascriptreact';
      if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'javascript';
      return 'typescript';
    },
  },
  {
    id: 'swift',
    displayName: 'Swift',
    extensions: ['.swift'],
    binaries: ['sourcekit-lsp', '/usr/bin/sourcekit-lsp'],
    args: [],
    rootMarkers: ['Package.swift', 'buildServer.json'],
    installHint: 'xcode-select --install',
    languageId: () => 'swift',
  },
  {
    id: 'rust',
    displayName: 'Rust',
    extensions: ['.rs'],
    binaries: [
      'rust-analyzer',
      '/opt/homebrew/bin/rust-analyzer',
      '/usr/local/bin/rust-analyzer',
      join(HOME, '.cargo/bin/rust-analyzer'),
    ],
    args: [],
    rootMarkers: ['Cargo.toml'],
    installHint: 'rustup component add rust-analyzer (or brew install rust-analyzer)',
    languageId: () => 'rust',
  },
  {
    id: 'go',
    displayName: 'Go',
    extensions: ['.go'],
    binaries: [
      'gopls',
      '/opt/homebrew/bin/gopls',
      '/usr/local/bin/gopls',
      join(HOME, 'go/bin/gopls'),
    ],
    args: [],
    rootMarkers: ['go.mod', 'go.work'],
    installHint: 'go install golang.org/x/tools/gopls@latest (or brew install gopls)',
    languageId: () => 'go',
  },
  {
    id: 'python',
    displayName: 'Python',
    extensions: ['.py', '.pyi'],
    binaries: [
      'basedpyright-langserver',
      'pyright-langserver',
      '/opt/homebrew/bin/basedpyright-langserver',
      '/opt/homebrew/bin/pyright-langserver',
      '/usr/local/bin/pyright-langserver',
    ],
    args: ['--stdio'],
    rootMarkers: ['pyproject.toml', 'pyrightconfig.json', 'setup.py', 'requirements.txt'],
    installHint: 'brew install pyright (or pipx install basedpyright)',
    languageId: () => 'python',
  },
  {
    id: 'clangd',
    displayName: 'C/C++',
    extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.m', '.mm'],
    binaries: [
      'clangd',
      '/usr/bin/clangd',
      '/opt/homebrew/opt/llvm/bin/clangd',
      '/usr/local/opt/llvm/bin/clangd',
    ],
    args: [],
    rootMarkers: ['compile_commands.json', 'CMakeLists.txt', 'Makefile', '.clangd'],
    installHint: 'xcode-select --install (or brew install llvm)',
    languageId(ext) {
      if (ext === '.c') return 'c';
      if (ext === '.m') return 'objective-c';
      if (ext === '.mm') return 'objective-cpp';
      return 'cpp';
    },
  },
];

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinary(candidates: readonly string[]): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes('/')) {
      if (await isExecutable(candidate)) return candidate;
      continue;
    }
    for (const dir of pathDirs) {
      const full = join(dir, candidate);
      if (await isExecutable(full)) return full;
    }
  }
  return null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk upward from `dirname(filePath)` to `boundary` (inclusive) looking for one of `markers`.
 * Returns `{ root, hasMarker }` so automatic post-edit diagnostics only fire inside real projects.
 */
export async function findProjectRoot(
  filePath: string,
  boundary: string,
  markers: readonly string[],
): Promise<{ root: string; hasMarker: boolean }> {
  const absBoundary = resolve(boundary);
  let current = resolve(dirname(filePath));
  while (true) {
    for (const marker of markers) {
      if (await exists(join(current, marker))) {
        return { root: current, hasMarker: true };
      }
    }
    if (current === absBoundary) break;
    const parent = dirname(current);
    if (parent === current) break;
    if (!parent.startsWith(absBoundary) && absBoundary !== '/') break;
    current = parent;
  }
  return { root: absBoundary, hasMarker: false };
}

export function severityLabel(severity?: number): 'error' | 'warning' | 'info' | 'hint' {
  if (severity === 1) return 'error';
  if (severity === 2) return 'warning';
  if (severity === 3) return 'info';
  return 'hint';
}

function diagnosticKey(d: LspDiagnostic): string {
  return `${d.severity ?? 0}:${d.code ?? ''}:${d.message}`;
}

export function formatDiagnosticLine(d: LspDiagnostic, displayPath?: string): string {
  const sev = severityLabel(d.severity);
  const tag = d.source && d.code !== undefined ? `[${d.source}/${d.code}]` : d.source ? `[${d.source}]` : d.code !== undefined ? `[${d.code}]` : '';
  const line = d.range.start.line + 1;
  const col = d.range.start.character + 1;
  const where = displayPath ? `${displayPath}:${line}:${col}` : `L${line}:${col}`;
  const msg = d.message.replace(/\s+/g, ' ').trim();
  return `- ${sev}${tag ? ` ${tag}` : ''} ${where}: ${msg}`;
}

export function displayPathRelative(filePathOrUri: string, cwd: string): string {
  const abs = filePathOrUri.startsWith('file://') ? fileURLToPath(filePathOrUri) : filePathOrUri;
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith('..') ? rel : abs;
}

export type ClientLookup =
  | { status: 'ready'; client: LspClient; spec: ServerSpec; root: string; languageId: string }
  | { status: 'missing_binary'; spec: ServerSpec; root: string }
  | { status: 'unsupported' };

export type LspManagerOptions = {
  home?: string | undefined;
  specs?: readonly ServerSpec[] | undefined;
  pluginSpecs?: (() => Promise<readonly ServerSpec[]>) | undefined;
  idleTtlMs?: number | undefined;
  postEditTimeoutMs?: number | undefined;
  onChange?: (() => void) | undefined;
  now?: (() => number) | undefined;
};

function mergeConfigSpecs(base: readonly ServerSpec[], raw: LspConfigFile): ServerSpec[] {
  const servers = raw.servers;
  if (!servers || typeof servers !== 'object') return [...base];
  const byId = new Map<string, ServerSpec>(base.map(spec => [spec.id, spec]));
  for (const [id, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.disabled) {
      byId.delete(id);
      continue;
    }
    const existing = byId.get(id);
    const extensions = Array.isArray(entry.extensions) && entry.extensions.length > 0
      ? entry.extensions.map(e => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
      : existing?.extensions;
    const binaries = typeof entry.command === 'string' && entry.command.trim()
      ? [entry.command.trim()]
      : existing?.binaries;
    if (!extensions?.length || !binaries?.length) continue;
    const langIdStr = typeof entry.languageId === 'string' && entry.languageId.trim() ? entry.languageId.trim() : undefined;
    byId.set(id, {
      id,
      displayName: typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : (existing?.displayName ?? id),
      extensions,
      binaries,
      args: Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : (existing?.args ?? []),
      rootMarkers: Array.isArray(entry.rootMarkers) ? entry.rootMarkers.filter((m): m is string => typeof m === 'string') : (existing?.rootMarkers ?? []),
      installHint: typeof entry.installHint === 'string' && entry.installHint.trim() ? entry.installHint.trim() : existing?.installHint,
      languageId: langIdStr ? () => langIdStr : (existing?.languageId ?? (() => id)),
    });
  }
  return [...byId.values()];
}

/**
 * Pool of lazily-started language servers keyed by `(serverId, rootPath)`.
 * Supports built-in presets, optional `<WIVYN_HOME>/lsp.json` overrides, once-per-project missing-binary hints,
 * idle eviction, and clean shutdown when Core stops.
 */
export class LspManager {
  private readonly baseSpecs: readonly ServerSpec[];
  private readonly pluginSpecsProvider?: (() => Promise<readonly ServerSpec[]>) | undefined;
  private readonly configPath: string | undefined;
  private readonly idleTtlMs: number;
  private readonly postEditTimeoutMs: number;
  private readonly onChange?: (() => void) | undefined;
  private readonly now: () => number;
  private readonly clients = new Map<string, Promise<LspClient>>();
  private readonly resolvedBins = new Map<string, string>();
  private readonly hintedMissing = new Set<string>();
  private cachedConfig: { mtimeMs: number; raw: LspConfigFile; specs: ServerSpec[] } | null = null;
  private readonly sweeper: NodeJS.Timeout;

  constructor(options: LspManagerOptions = {}) {
    this.baseSpecs = options.specs ?? DEFAULT_SERVER_SPECS;
    this.pluginSpecsProvider = options.pluginSpecs;
    this.configPath = options.home ? join(options.home, 'lsp.json') : undefined;
    this.idleTtlMs = options.idleTtlMs ?? 5 * 60 * 1000;
    this.postEditTimeoutMs = options.postEditTimeoutMs ?? 2500;
    this.onChange = options.onChange;
    this.now = options.now ?? systemNow;
    this.sweeper = setInterval(() => { void this.evictIdle(); }, 60_000);
    this.sweeper.unref?.();
  }

  refreshPluginSpecs(): void {
    this.resolvedBins.clear();
    this.onChange?.();
  }

  private async combinedBaseSpecs(): Promise<readonly ServerSpec[]> {
    if (!this.pluginSpecsProvider) return this.baseSpecs;
    const fromPlugins = await this.pluginSpecsProvider().catch(() => []);
    if (fromPlugins.length === 0) return this.baseSpecs;
    const byId = new Map<string, ServerSpec>(this.baseSpecs.map(s => [s.id, s]));
    for (const spec of fromPlugins) {
      if (!byId.has(spec.id)) byId.set(spec.id, spec);
    }
    return [...byId.values()];
  }

  private async readConfigFile(): Promise<LspConfigFile> {
    if (!this.configPath) return {};
    const info = await stat(this.configPath).catch(() => null);
    if (!info || !info.isFile()) {
      if (this.cachedConfig) {
        this.cachedConfig = null;
        this.resolvedBins.clear();
      }
      return {};
    }
    if (this.cachedConfig && this.cachedConfig.mtimeMs === info.mtimeMs) {
      return this.cachedConfig.raw;
    }
    try {
      const parsed = JSON.parse(await readFile(this.configPath, 'utf8')) as LspConfigFile;
      const specs = mergeConfigSpecs(this.baseSpecs, parsed);
      this.cachedConfig = { mtimeMs: info.mtimeMs, raw: parsed, specs };
      this.resolvedBins.clear();
      return parsed;
    } catch {
      return {};
    }
  }

  async activeSpecs(): Promise<readonly ServerSpec[]> {
    const base = await this.combinedBaseSpecs();
    if (!this.configPath) return base;
    const raw = await this.readConfigFile();
    return mergeConfigSpecs(base, raw);
  }

  async specFor(filePath: string): Promise<ServerSpec | undefined> {
    const ext = extname(filePath).toLowerCase();
    const specs = await this.activeSpecs();
    return specs.find(spec => spec.extensions.includes(ext));
  }

  /**
   * Resolve an executable for `spec`. Only positive hits are cached so a newly installed
   * language server is picked up immediately on the next call without restarting Core.
   */
  private async binaryFor(spec: ServerSpec): Promise<string | null> {
    const cached = this.resolvedBins.get(spec.id);
    if (cached && await isExecutable(cached)) return cached;
    this.resolvedBins.delete(spec.id);
    const found = await resolveBinary(spec.binaries);
    if (found) this.resolvedBins.set(spec.id, found);
    return found;
  }

  async lookupClient(
    filePath: string,
    cwd: string,
    { requireProjectMarker = false }: { requireProjectMarker?: boolean } = {},
  ): Promise<ClientLookup> {
    if (process.env.WIVYN_LSP_DISABLE === '1') return { status: 'unsupported' };
    const spec = await this.specFor(filePath);
    if (!spec) return { status: 'unsupported' };

    const { root, hasMarker } = await findProjectRoot(filePath, cwd, spec.rootMarkers);
    if (requireProjectMarker && !hasMarker) return { status: 'unsupported' };

    const bin = await this.binaryFor(spec);
    if (!bin) return { status: 'missing_binary', spec, root };

    const key = `${spec.id}:${root}`;
    this.hintedMissing.delete(key);

    let pending = this.clients.get(key);
    if (pending) {
      const existing = await pending.catch(() => null);
      if (existing && !existing.isClosed) {
        existing.lastUsedAt = this.now();
        return { status: 'ready', client: existing, spec, root, languageId: spec.languageId(extname(filePath).toLowerCase()) };
      }
      this.clients.delete(key);
    }

    pending = (async () => {
      const client = new LspClient(
        bin,
        spec.args,
        root,
        () => {
          if (this.clients.get(key) === pending) {
            this.clients.delete(key);
            this.onChange?.();
          }
        },
        this.now,
      );
      try {
        await client.initialize();
        this.onChange?.();
        return client;
      } catch (err) {
        await client.close().catch(() => {});
        this.clients.delete(key);
        throw err;
      }
    })();

    this.clients.set(key, pending);
    try {
      const client = await pending;
      return { status: 'ready', client, spec, root, languageId: spec.languageId(extname(filePath).toLowerCase()) };
    } catch {
      return { status: 'unsupported' };
    }
  }

  /**
   * Snapshot cached diagnostics for a file before an edit, only if the server is already warm.
   * Never spawns a server before the edit.
   */
  async snapshotBaseline(filePath: string, cwd: string): Promise<Set<string> | null> {
    if (process.env.WIVYN_LSP_DISABLE === '1') return null;
    const absPath = resolve(cwd, filePath);
    const spec = await this.specFor(absPath);
    if (!spec) return null;
    const { root, hasMarker } = await findProjectRoot(absPath, cwd, spec.rootMarkers);
    if (!hasMarker) return null;
    const pending = this.clients.get(`${spec.id}:${root}`);
    if (!pending) return null;
    const client = await pending.catch(() => null);
    if (!client || client.isClosed) return null;
    const uri = pathToFileURL(absPath).href;
    const existing = client.getCachedDiagnostics(uri);
    return new Set(existing.map(diagnosticKey));
  }

  /**
   * Format a missing-LSP guidance message. When `oncePerProject` is true, each `(spec, root)`
   * is reported at most once per session so repeated edits never spam.
   */
  formatMissingHint(spec: ServerSpec, root: string, { oncePerProject = false }: { oncePerProject?: boolean } = {}): string | null {
    const key = `${spec.id}:${root}`;
    if (oncePerProject) {
      if (this.hintedMissing.has(key)) return null;
      this.hintedMissing.add(key);
    }
    const binName = spec.binaries[0] ?? spec.id;
    const install = spec.installHint ? ` (e.g. \`${spec.installHint}\`)` : '';
    return `LSP note: ${spec.displayName} language server (\`${binName}\`) is not installed. Ask the owner with \`ask_owner\` whether to install it${install} for semantic navigation and live diagnostics.`;
  }

  /**
   * Sync a newly written/edited file to its language server and return a compact summary of errors
   * (plus any newly introduced warnings compared to `baseline`), a once-per-project missing-LSP hint,
   * or `null` when clean/unavailable.
   */
  async diagnosticsAfterWrite(
    filePath: string,
    cwd: string,
    baseline: Set<string> | null = null,
  ): Promise<string | null> {
    try {
      const absPath = resolve(cwd, filePath);
      const lookup = await this.lookupClient(absPath, cwd, { requireProjectMarker: true });
      if (lookup.status === 'unsupported') return null;
      if (lookup.status === 'missing_binary') {
        return this.formatMissingHint(lookup.spec, lookup.root, { oncePerProject: true });
      }

      const text = await readFile(absPath, 'utf8').catch(() => null);
      if (text === null) return null;

      const { uri, diagSeqBefore } = await lookup.client.syncDocument(absPath, lookup.languageId, text, { save: true });
      const items = await lookup.client.getDiagnostics(uri, {
        waitForUpdateAfter: diagSeqBefore,
        timeoutMs: this.postEditTimeoutMs,
      });

      const relevant = items.filter(d => {
        if (d.severity === 1) return true; // always surface errors
        if (d.severity === 2 && baseline && !baseline.has(diagnosticKey(d))) return true; // newly added warnings
        return false;
      });

      if (relevant.length === 0) return null;

      const shown = relevant.slice(0, 15);
      const display = displayPathRelative(absPath, cwd);
      const errorCount = relevant.filter(d => d.severity === 1).length;
      const warnCount = relevant.length - errorCount;
      const counts = [
        errorCount > 0 ? `${errorCount} error${errorCount === 1 ? '' : 's'}` : '',
        warnCount > 0 ? `${warnCount} new warning${warnCount === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(', ');
      const extra = relevant.length > shown.length ? `\n…and ${relevant.length - shown.length} more.` : '';
      return `LSP diagnostics for ${display} (${counts}):\n${shown.map(d => formatDiagnosticLine(d)).join('\n')}${extra}`;
    } catch {
      return null;
    }
  }

  /** Snapshot of all built-in + custom language servers and their live running instances. */
  async status(): Promise<LspOverview> {
    const rawConfig = await this.readConfigFile();
    const customMap = rawConfig.servers ?? {};
    const active = await this.activeSpecs();
    const activeById = new Map(active.map(s => [s.id, s]));

    // Build ordered union of baseSpecs + plugin specs + custom specs (keeping disabled built-in specs visible in UI)
    const combinedBase = await this.combinedBaseSpecs();
    const orderedIds: string[] = [];
    for (const s of combinedBase) orderedIds.push(s.id);
    for (const id of Object.keys(customMap)) {
      if (!orderedIds.includes(id)) orderedIds.push(id);
    }

    // Collect live running instances grouped by server id
    const runningById = new Map<string, LspActiveInstance[]>();
    for (const [key, pending] of [...this.clients.entries()]) {
      const client = await pending.catch(() => null);
      if (!client || client.isClosed) {
        this.clients.delete(key);
        continue;
      }
      const sep = key.indexOf(':');
      const id = sep > 0 ? key.slice(0, sep) : key;
      const list = runningById.get(id) ?? [];
      list.push({
        root: client.rootPath,
        openedDocs: client.openedDocCount,
        lastUsedAt: Math.trunc(client.lastUsedAt),
      });
      runningById.set(id, list);
    }

    const servers: LspServerStatus[] = [];
    for (const id of orderedIds) {
      const customEntry = customMap[id];
      const baseSpec = combinedBase.find(s => s.id === id);
      const isDisabled = Boolean(customEntry?.disabled);
      const spec = activeById.get(id) ?? baseSpec;
      if (!spec) {
        // Custom-only disabled entry without full fields
        if (customEntry && Array.isArray(customEntry.extensions) && customEntry.extensions.length > 0) {
          servers.push({
            id,
            displayName: customEntry.displayName?.trim() || id,
            extensions: customEntry.extensions,
            status: 'disabled',
            binary: null,
            installHint: customEntry.installHint?.trim() || null,
            custom: true,
            instances: [],
          });
        }
        continue;
      }

      const instances = (runningById.get(id) ?? []).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
      if (isDisabled) {
        servers.push({
          id: spec.id,
          displayName: spec.displayName,
          extensions: [...spec.extensions],
          status: 'disabled',
          binary: null,
          installHint: spec.installHint ?? null,
          custom: Boolean(customEntry),
          ...(spec.plugin ? { plugin: spec.plugin } : {}),
          ...(spec.icon ? { icon: spec.icon } : {}),
          instances: [],
        });
        continue;
      }

      const binary = await this.binaryFor(spec);
      const status: LspServerStatus['status'] = instances.length > 0 ? 'active' : binary ? 'ready' : 'missing';
      servers.push({
        id: spec.id,
        displayName: spec.displayName,
        extensions: [...spec.extensions],
        status,
        binary,
        installHint: spec.installHint ?? null,
        custom: Boolean(customEntry),
        ...(spec.plugin ? { plugin: spec.plugin } : {}),
        ...(spec.icon ? { icon: spec.icon } : {}),
        instances,
      });
    }

    return {
      configPath: this.configPath ?? join(HOME, '.wivyn', 'lsp.json'),
      servers,
    };
  }

  /** Enable or disable a language server by id, persisting to `<WIVYN_HOME>/lsp.json`. */
  async setEnabled(id: string, enabled: boolean): Promise<LspOverview> {
    if (this.configPath) {
      const current = await this.readConfigFile();
      const servers: Record<string, CustomServerConfig> = { ...(current.servers ?? {}) };
      const existing = { ...(servers[id] ?? {}) };
      if (enabled) {
        delete existing.disabled;
        if (Object.keys(existing).length === 0) delete servers[id];
        else servers[id] = existing;
      } else {
        servers[id] = { ...existing, disabled: true };
      }
      await mkdir(dirname(this.configPath), { recursive: true });
      await writeFile(this.configPath, `${JSON.stringify({ ...current, servers }, null, 2)}\n`, 'utf8');
      this.cachedConfig = null;
      this.resolvedBins.clear();
    }
    if (!enabled) {
      await this.stopServer(id, undefined, { notify: false });
    }
    this.onChange?.();
    return this.status();
  }

  /** Stop one running instance (by `root`) or all running instances of server `id`. */
  async stopServer(id: string, root?: string, { notify = true }: { notify?: boolean } = {}): Promise<LspOverview> {
    const prefix = `${id}:`;
    const toClose: Promise<LspClient>[] = [];
    for (const [key, pending] of [...this.clients.entries()]) {
      if (!key.startsWith(prefix)) continue;
      if (root && key !== `${id}:${root}`) continue;
      this.clients.delete(key);
      toClose.push(pending);
    }
    await Promise.all(toClose.map(async p => {
      const client = await p.catch(() => null);
      await client?.close().catch(() => {});
    }));
    if (notify) this.onChange?.();
    return this.status();
  }

  private async evictIdle(): Promise<void> {
    const now = this.now();
    let changed = false;
    for (const [key, pending] of [...this.clients.entries()]) {
      const client = await pending.catch(() => null);
      if (!client || client.isClosed) {
        this.clients.delete(key);
        changed = true;
        continue;
      }
      if (now - client.lastUsedAt > this.idleTtlMs) {
        this.clients.delete(key);
        await client.close().catch(() => {});
        changed = true;
      }
    }
    if (changed) this.onChange?.();
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(all.map(async p => {
      const client = await p.catch(() => null);
      await client?.close().catch(() => {});
    }));
  }
}
