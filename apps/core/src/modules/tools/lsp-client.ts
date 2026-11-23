import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { systemNow } from '../../runtime/clock.js';

export type LspPosition = { line: number; character: number };
export type LspRange = { start: LspPosition; end: LspPosition };
export type LspLocation = { uri: string; range: LspRange };
export type LspLocationLink = { targetUri: string; targetRange: LspRange; targetSelectionRange?: LspRange };

export type LspDiagnostic = {
  range: LspRange;
  severity?: number | undefined; // 1=Error, 2=Warning, 3=Info, 4=Hint
  code?: string | number | undefined;
  source?: string | undefined;
  message: string;
};

export type LspDocumentSymbol = {
  name: string;
  detail?: string | undefined;
  kind: number;
  range: LspRange;
  selectionRange?: LspRange | undefined;
  children?: LspDocumentSymbol[] | undefined;
};

export type LspSymbolInformation = {
  name: string;
  kind: number;
  location: LspLocation;
  containerName?: string | undefined;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

type DiagnosticWaiter = {
  resolve: (diagnostics: LspDiagnostic[]) => void;
  timer: NodeJS.Timeout;
};

/**
 * Minimal, zero-dependency LSP JSON-RPC 2.0 client over stdio.
 * Handles UTF-8 Content-Length framing, document lifecycle sync, and publishDiagnostics tracking.
 */
export class LspClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly openedDocs = new Map<string, { version: number; text: string }>();
  private readonly diagnostics = new Map<string, { version: number; items: LspDiagnostic[] }>();
  private readonly diagWaiters = new Map<string, Set<DiagnosticWaiter>>();
  private closed = false;
  private initialized = false;
  private supportsPullDiagnostics = false;
  private readonly now: () => number;
  public lastUsedAt: number;
  private readonly onExit?: (() => void) | undefined;

  constructor(
    public readonly command: string,
    public readonly args: readonly string[],
    public readonly rootPath: string,
    onExit?: () => void,
    now: () => number = systemNow,
  ) {
    this.now = now;
    this.lastUsedAt = now();
    this.onExit = onExit;
    this.child = spawn(command, [...args], {
      cwd: rootPath,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    this.child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.on('data', () => { /* ignore noisy language-server logs */ });
    this.child.on('exit', () => this.handleClose(new Error(`LSP server (${command}) exited`)));
    this.child.on('error', err => this.handleClose(err));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get openedDocCount(): number {
    return this.openedDocs.size;
  }

  async initialize(timeoutMs = 10_000): Promise<void> {
    if (this.initialized) return;
    const rootUri = pathToFileURL(this.rootPath).href;
    const result = await this.request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'wivyn', version: '0.3' },
      rootPath: this.rootPath,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: this.rootPath.split('/').at(-1) || 'workspace' }],
      capabilities: {
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: true },
          definition: { dynamicRegistration: false, linkSupport: true },
          references: { dynamicRegistration: false },
          documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: { relatedInformation: false, versionSupport: true },
          diagnostic: { dynamicRegistration: false },
        },
        workspace: { workspaceFolders: true },
      },
    }, timeoutMs) as { capabilities?: { diagnosticProvider?: unknown } } | null;

    this.supportsPullDiagnostics = Boolean(result?.capabilities?.diagnosticProvider);
    this.notify('initialized', {});
    this.initialized = true;
  }

  async syncDocument(filePath: string, languageId: string, text: string, { save = false }: { save?: boolean } = {}): Promise<{ uri: string; changed: boolean; diagSeqBefore: number }> {
    this.lastUsedAt = this.now();
    const uri = pathToFileURL(filePath).href;
    const diagSeqBefore = this.diagnostics.get(uri)?.version ?? 0;
    const existing = this.openedDocs.get(uri);
    if (!existing) {
      this.openedDocs.set(uri, { version: 1, text });
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId, version: 1, text },
      });
      return { uri, changed: true, diagSeqBefore };
    }
    if (existing.text !== text) {
      const version = existing.version + 1;
      this.openedDocs.set(uri, { version, text });
      this.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
      if (save) {
        this.notify('textDocument/didSave', { textDocument: { uri }, text });
      }
      return { uri, changed: true, diagSeqBefore };
    }
    if (save) {
      this.notify('textDocument/didSave', { textDocument: { uri }, text });
    }
    return { uri, changed: false, diagSeqBefore };
  }

  getCachedDiagnostics(uri: string): LspDiagnostic[] {
    return this.diagnostics.get(uri)?.items ?? [];
  }

  async getDiagnostics(uri: string, { waitForUpdateAfter, timeoutMs = 2500 }: { waitForUpdateAfter?: number | undefined; timeoutMs?: number | undefined } = {}): Promise<LspDiagnostic[]> {
    this.lastUsedAt = this.now();
    if (this.supportsPullDiagnostics) {
      try {
        const res = await this.request('textDocument/diagnostic', { textDocument: { uri } }, timeoutMs) as { kind?: string; items?: LspDiagnostic[] } | null;
        if (res && res.kind === 'full' && Array.isArray(res.items)) {
          const prev = this.diagnostics.get(uri)?.version ?? 0;
          this.diagnostics.set(uri, { version: prev + 1, items: res.items });
          return res.items;
        }
      } catch {
        // Fall through to push diagnostics
      }
    }

    const current = this.diagnostics.get(uri);
    if (waitForUpdateAfter === undefined && current && current.version > 0) {
      return current.items;
    }
    if (waitForUpdateAfter !== undefined && current && current.version > waitForUpdateAfter) {
      return current.items;
    }

    return new Promise<LspDiagnostic[]>(resolve => {
      const waiters = this.diagWaiters.get(uri) ?? new Set();
      this.diagWaiters.set(uri, waiters);
      const waiter: DiagnosticWaiter = {
        resolve: items => {
          clearTimeout(waiter.timer);
          waiters.delete(waiter);
          resolve(items);
        },
        timer: setTimeout(() => {
          waiters.delete(waiter);
          resolve(this.diagnostics.get(uri)?.items ?? []);
        }, timeoutMs),
      };
      waiter.timer.unref?.();
      waiters.add(waiter);
    });
  }

  async definition(uri: string, position: LspPosition, timeoutMs = 8000): Promise<LspLocation[]> {
    this.lastUsedAt = this.now();
    const res = await this.request('textDocument/definition', { textDocument: { uri }, position }, timeoutMs);
    return normalizeLocations(res);
  }

  async references(uri: string, position: LspPosition, includeDeclaration = true, timeoutMs = 8000): Promise<LspLocation[]> {
    this.lastUsedAt = this.now();
    const res = await this.request('textDocument/references', {
      textDocument: { uri },
      position,
      context: { includeDeclaration },
    }, timeoutMs);
    return normalizeLocations(res);
  }

  async documentSymbols(uri: string, timeoutMs = 8000): Promise<(LspDocumentSymbol | LspSymbolInformation)[]> {
    this.lastUsedAt = this.now();
    const res = await this.request('textDocument/documentSymbol', { textDocument: { uri } }, timeoutMs);
    return Array.isArray(res) ? res as (LspDocumentSymbol | LspSymbolInformation)[] : [];
  }

  request(method: string, params: unknown, timeoutMs = 10_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(`LSP server (${this.command}) is closed`));
    this.lastUsedAt = this.now();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.lastUsedAt = this.now();
    this.writeMessage({ jsonrpc: '2.0', method, params });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await this.request('shutdown', null, 500).catch(() => {});
      this.notify('exit', null);
    } finally {
      this.handleClose(new Error('LSP client closed'));
      if (!this.child.killed && this.child.exitCode === null) {
        this.child.kill('SIGTERM');
        const killTimer = setTimeout(() => {
          if (this.child.exitCode === null) this.child.kill('SIGKILL');
        }, 500);
        killTimer.unref?.();
      }
    }
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (this.closed || !this.child.stdin.writable) return;
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    this.child.stdin.write(Buffer.concat([header, body]));
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        // Malformed header; discard up to separator
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const contentLength = Number(match[1]);
      const messageEnd = headerEnd + 4 + contentLength;
      if (this.buffer.length < messageEnd) return;
      const bodyBytes = this.buffer.subarray(headerEnd + 4, messageEnd);
      this.buffer = this.buffer.subarray(messageEnd);
      try {
        const msg = JSON.parse(bodyBytes.toString('utf8')) as {
          id?: number | string;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { code?: number; message?: string };
        };
        this.handleMessage(msg);
      } catch { /* ignore malformed JSON */ }
    }
  }

  private handleMessage(msg: {
    id?: number | string;
    method?: string;
    params?: unknown;
    result?: unknown;
    error?: { code?: number; message?: string };
  }): void {
    // Response to our request
    if (typeof msg.id === 'number' && msg.method === undefined) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(msg.error.message ?? `LSP error ${msg.error.code ?? ''}`));
      else pending.resolve(msg.result);
      return;
    }

    // Server-initiated request: reply with null so the server never stalls
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this.writeMessage({ jsonrpc: '2.0', id: msg.id, result: null });
      return;
    }

    // Server notification
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params && typeof msg.params === 'object') {
      const { uri, diagnostics } = msg.params as { uri?: string; diagnostics?: LspDiagnostic[] };
      if (typeof uri === 'string' && Array.isArray(diagnostics)) {
        const prev = this.diagnostics.get(uri)?.version ?? 0;
        this.diagnostics.set(uri, { version: prev + 1, items: diagnostics });
        const waiters = this.diagWaiters.get(uri);
        if (waiters) {
          for (const waiter of [...waiters]) waiter.resolve(diagnostics);
        }
      }
    }
  }

  private handleClose(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
    for (const [uri, waiters] of this.diagWaiters) {
      for (const waiter of [...waiters]) waiter.resolve(this.diagnostics.get(uri)?.items ?? []);
    }
    this.diagWaiters.clear();
    this.onExit?.();
  }
}

function normalizeLocations(raw: unknown): LspLocation[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: LspLocation[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const loc = item as Partial<LspLocation & LspLocationLink>;
    if (typeof loc.uri === 'string' && loc.range) {
      out.push({ uri: loc.uri, range: loc.range });
    } else if (typeof loc.targetUri === 'string' && (loc.targetSelectionRange || loc.targetRange)) {
      out.push({ uri: loc.targetUri, range: (loc.targetSelectionRange ?? loc.targetRange)! });
    }
  }
  return out;
}
