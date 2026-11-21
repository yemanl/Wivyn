import { access, readFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LspClient, type LspDiagnostic } from './lsp-client.js';

export type ServerSpec = {
  readonly id: string;
  readonly extensions: readonly string[];
  readonly binaries: readonly string[];
  readonly args: readonly string[];
  readonly rootMarkers: readonly string[];
  readonly languageId: (ext: string) => string;
};

export const DEFAULT_SERVER_SPECS: readonly ServerSpec[] = [
  {
    id: 'typescript',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    binaries: [
      'typescript-language-server',
      '/opt/homebrew/bin/typescript-language-server',
      '/usr/local/bin/typescript-language-server',
    ],
    args: ['--stdio'],
    rootMarkers: ['tsconfig.json', 'jsconfig.json', 'package.json'],
    languageId(ext) {
      if (ext === '.tsx') return 'typescriptreact';
      if (ext === '.jsx') return 'javascriptreact';
      if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'javascript';
      return 'typescript';
    },
  },
  {
    id: 'swift',
    extensions: ['.swift'],
    binaries: ['sourcekit-lsp', '/usr/bin/sourcekit-lsp'],
    args: [],
    rootMarkers: ['Package.swift', 'buildServer.json'],
    languageId: () => 'swift',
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
    // Do not walk above boundary if filePath is inside boundary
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

export type LspManagerOptions = {
  specs?: readonly ServerSpec[] | undefined;
  idleTtlMs?: number | undefined;
  postEditTimeoutMs?: number | undefined;
};

/**
 * Pool of lazily-started language servers keyed by `(serverId, rootPath)`.
 * Evicts idle servers automatically and shuts everything down cleanly when Core stops.
 */
export class LspManager {
  private readonly specs: readonly ServerSpec[];
  private readonly idleTtlMs: number;
  private readonly postEditTimeoutMs: number;
  private readonly clients = new Map<string, Promise<LspClient>>();
  private readonly resolvedBins = new Map<string, Promise<string | null>>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(options: LspManagerOptions = {}) {
    this.specs = options.specs ?? DEFAULT_SERVER_SPECS;
    this.idleTtlMs = options.idleTtlMs ?? 5 * 60 * 1000;
    this.postEditTimeoutMs = options.postEditTimeoutMs ?? 2500;
    this.sweeper = setInterval(() => { void this.evictIdle(); }, 60_000);
    this.sweeper.unref?.();
  }

  specFor(filePath: string): ServerSpec | undefined {
    const ext = extname(filePath).toLowerCase();
    return this.specs.find(spec => spec.extensions.includes(ext));
  }

  private binaryFor(spec: ServerSpec): Promise<string | null> {
    let cached = this.resolvedBins.get(spec.id);
    if (!cached) {
      cached = resolveBinary(spec.binaries);
      this.resolvedBins.set(spec.id, cached);
    }
    return cached;
  }

  async clientFor(
    filePath: string,
    cwd: string,
    { requireProjectMarker = false }: { requireProjectMarker?: boolean } = {},
  ): Promise<{ client: LspClient; spec: ServerSpec; root: string; languageId: string } | null> {
    if (process.env.WIVYN_LSP_DISABLE === '1') return null;
    const spec = this.specFor(filePath);
    if (!spec) return null;

    const { root, hasMarker } = await findProjectRoot(filePath, cwd, spec.rootMarkers);
    if (requireProjectMarker && !hasMarker) return null;

    const bin = await this.binaryFor(spec);
    if (!bin) return null;

    const key = `${spec.id}:${root}`;
    let pending = this.clients.get(key);
    if (pending) {
      const existing = await pending.catch(() => null);
      if (existing && !existing.isClosed) {
        existing.lastUsedAt = Date.now();
        return { client: existing, spec, root, languageId: spec.languageId(extname(filePath).toLowerCase()) };
      }
      this.clients.delete(key);
    }

    pending = (async () => {
      const client = new LspClient(bin, spec.args, root);
      try {
        await client.initialize();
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
      return { client, spec, root, languageId: spec.languageId(extname(filePath).toLowerCase()) };
    } catch {
      return null;
    }
  }

  /**
   * Snapshot cached diagnostics for a file before an edit, only if the server is already warm.
   * Never spawns a server before the edit.
   */
  async snapshotBaseline(filePath: string, cwd: string): Promise<Set<string> | null> {
    if (process.env.WIVYN_LSP_DISABLE === '1') return null;
    const absPath = resolve(cwd, filePath);
    const spec = this.specFor(absPath);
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
   * Sync a newly written/edited file to its language server and return a compact summary of errors
   * (plus any newly introduced warnings compared to `baseline`), or `null` when clean/unavailable.
   */
  async diagnosticsAfterWrite(
    filePath: string,
    cwd: string,
    baseline: Set<string> | null = null,
  ): Promise<string | null> {
    try {
      const absPath = resolve(cwd, filePath);
      const session = await this.clientFor(absPath, cwd, { requireProjectMarker: true });
      if (!session) return null;
      const text = await readFile(absPath, 'utf8').catch(() => null);
      if (text === null) return null;

      const { uri, diagSeqBefore } = await session.client.syncDocument(absPath, session.languageId, text, { save: true });
      const items = await session.client.getDiagnostics(uri, {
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

  private async evictIdle(): Promise<void> {
    const now = Date.now();
    for (const [key, pending] of [...this.clients.entries()]) {
      const client = await pending.catch(() => null);
      if (!client || client.isClosed) {
        this.clients.delete(key);
        continue;
      }
      if (now - client.lastUsedAt > this.idleTtlMs) {
        this.clients.delete(key);
        await client.close().catch(() => {});
      }
    }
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
