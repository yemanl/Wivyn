import { Client, specTypeSchemas, type Tool, type Transport } from '@modelcontextprotocol/client';
import {
  McpMutationSchema,
  ModuleError,
  type McpMutation,
  type McpServer,
  type McpServerStatus,
  type McpTransportKind,
} from '@wivyn/protocol';
import { type McpProtocolIcon, resolveMcpOfficialIcon } from '../../runtime/brand-icons.js';
import { createSerialQueue } from '../../runtime/serial-queue.js';
import type { EventIngestResult } from '../automations/webhook.js';
import {
  buildAuthHint,
  computeSchemaVersion,
  executeConnectorCall,
  formatSafeError,
  isAuthError,
  isReadOnlyTool,
  MAX_CALL_OUTPUT_CHARS,
  type CallRuntimeHandle,
} from './call.js';
import {
  parsePastedServers,
  readConfig,
  transportKindOf,
  writeConfig,
} from './config.js';
import {
  type ConnectorEventSource,
  buildProgrammaticEvent,
  normalizeNotification,
} from './events.js';
import {
  type ConnectorSecretBag,
  EMPTY_SECRET_BAG,
  resolveServerEntry,
  scrubConnectorText,
  scrubConnectorTextWithEdits,
  scrubConnectorValue,
} from './secrets.js';
import { appendRedactedStderr, createDefaultTransport, StderrTailBuffer } from './transport.js';
import type {
  ConnectorCallOutcome,
  ConnectorEventInput,
  ConnectorHealthIssue,
  ConnectorTransportFactory,
  McpModuleOptions,
  ServerEntry,
} from './types.js';

export { computeSchemaVersion, isReadOnlyTool, MAX_CALL_OUTPUT_CHARS };

export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_CALL_TIMEOUT_MS = 60_000;
export const DEFAULT_LIST_CHANGED_DEBOUNCE_MS = 150;
export const MAX_MCP_SERVERS = 256;
export const MAX_MCP_ICON_CHARS = 65_536;

type ServerInfoLike = {
  readonly name?: string;
  readonly title?: string;
  readonly description?: string;
  readonly websiteUrl?: string;
  readonly icons?: readonly McpProtocolIcon[];
};

type ConnectorRuntime = CallRuntimeHandle & {
  serialized: string;
  transportKind: McpTransportKind;
  configuredDescription: string;
  description: string;
  icon?: string | undefined;
  listChangedTimer?: ReturnType<typeof setTimeout> | undefined;
  connectInFlight?: Promise<boolean> | undefined;
  reconnectFromGeneration: number | null;
  refreshInFlight?: Promise<RefreshToolsResult> | undefined;
  pendingClient?: Client | undefined;
  pendingTransport?: Transport | undefined;
  pendingConnectAbort?: AbortController | undefined;
  stderrTail: StderrTailBuffer;
};

type RefreshToolsResult =
  | {
      readonly ok: true;
      readonly previousSchemaVersion: string | null;
      readonly schemaVersion: string | null;
      readonly toolCount: number;
    }
  | { readonly ok: false };

export type ConnectorToolRecord = {
  readonly connector: string;
  readonly status: McpServerStatus;
  readonly schemaVersion: string | null;
  readonly tool: Tool;
  readonly secrets: ConnectorSecretBag;
};

export type ConnectorManagerDeps = {
  readonly home: string;
  readonly dataDirectory?: string | undefined;
  readonly now: () => number;
  readonly emitChanged: () => void;
  readonly onReconciled?: () => void;
  readonly eventSource: ConnectorEventSource;
  readonly options?: McpModuleOptions | undefined;
};

/**
 * Manages the Personal-Agent MCP connector lifecycle:
 * - Serialized reconciliation of `<home>/mcp.json`
 * - Six-state health machine (`connected | connecting | needs_auth | degraded | disconnected | error`)
 * - Connect-time `${VAR}` secret resolution & layered redaction
 * - Paginated `tools/list` & deterministic `schemaVersion`
 * - Safe single-retry `connector_call` dispatch & inbound MCP notification bridging
 */
export class ConnectorManager {
  private readonly home: string;
  private readonly dataDirectory?: string | undefined;
  private readonly now: () => number;
  private readonly emitChangedCb: () => void;
  private readonly onReconciledCb?: (() => void) | undefined;
  private readonly eventSource: ConnectorEventSource;
  private readonly envOption: McpModuleOptions['env'];
  private readonly transportFactory?: ConnectorTransportFactory | undefined;
  private readonly connectTimeoutMs: number;
  private readonly defaultCallTimeoutMs: number;
  private readonly listChangedDebounceMs: number;

  private readonly runtimes = new Map<string, ConnectorRuntime>();
  private readonly serialize = createSerialQueue();
  private started = false;
  private stopped = false;

  constructor(deps: ConnectorManagerDeps) {
    this.home = deps.home;
    this.dataDirectory = deps.dataDirectory;
    this.now = deps.now;
    this.emitChangedCb = deps.emitChanged;
    this.onReconciledCb = deps.onReconciled;
    this.eventSource = deps.eventSource;
    this.envOption = deps.options?.env;
    this.transportFactory = deps.options?.transportFactory;
    this.connectTimeoutMs = deps.options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.defaultCallTimeoutMs = deps.options?.defaultCallTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.listChangedDebounceMs = deps.options?.listChangedDebounceMs ?? DEFAULT_LIST_CHANGED_DEBOUNCE_MS;
  }

  private currentEnv(): NodeJS.ProcessEnv {
    if (typeof this.envOption === 'function') return this.envOption();
    return this.envOption ?? process.env;
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString();
  }

  private notifyChanged(): void {
    if (this.started && !this.stopped) {
      this.emitChangedCb();
    }
  }

  markReady(): void {
    this.started = true;
  }

  private toWireServer(rt: ConnectorRuntime): McpServer {
    return {
      name: rt.name,
      description: scrubConnectorText(rt.description, rt.secrets).slice(0, 2000),
      status: rt.status,
      transport: rt.transportKind,
      toolCount: rt.toolCount,
      schemaVersion: rt.schemaVersion,
      lastCheckedAt: rt.lastCheckedAt,
      lastLatencyMs: rt.lastLatencyMs,
      lastError: rt.lastError === null ? null : scrubConnectorText(rt.lastError, rt.secrets).slice(0, 500),
      authHint: rt.authHint === null ? null : scrubConnectorText(rt.authHint, rt.secrets).slice(0, 300),
      ...(rt.icon ? { icon: rt.icon } : {}),
    };
  }

  list(): readonly McpServer[] {
    return [...this.runtimes.values()].map(rt => this.toWireServer(rt));
  }

  /** Cache-stable static connector catalog entries (name + static configured description only). */
  staticCatalog(): readonly { readonly name: string; readonly description: string }[] {
    return [...this.runtimes.values()].map(rt => ({
      name: rt.name,
      description: rt.configuredDescription,
    }));
  }

  get(name: string): McpServer | undefined {
    const rt = this.runtimes.get(name);
    return rt ? this.toWireServer(rt) : undefined;
  }

  /** Returns the bounded, secret-redacted stdio stderr tail for a connector (or `null` if empty). */
  recentStderr(name: string): string | null {
    const rt = this.runtimes.get(name);
    if (!rt) return null;
    const raw = rt.stderrTail.tail({ maxLines: 20, maxChars: 2_000 });
    if (!raw) return null;
    const scrubbed = scrubConnectorText(raw, rt.secrets).trim();
    return scrubbed || null;
  }

  connectorNames(): string[] {
    return [...this.runtimes.keys()].sort();
  }

  totalToolCount(): number {
    let total = 0;
    for (const rt of this.runtimes.values()) {
      if (rt.status === 'connected') total += rt.toolCount;
    }
    return total;
  }

  unhealthyConnectors(): readonly ConnectorHealthIssue[] {
    const issues: ConnectorHealthIssue[] = [];
    for (const rt of this.runtimes.values()) {
      if (rt.status === 'needs_auth' || rt.status === 'degraded' || rt.status === 'error') {
        const wire = this.toWireServer(rt);
        issues.push({
          name: wire.name,
          status: rt.status,
          toolCount: wire.toolCount,
          lastError: wire.lastError,
          authHint: wire.authHint,
          lastCheckedAt: wire.lastCheckedAt,
        });
      }
    }
    return issues.sort((a, b) => a.name.localeCompare(b.name));
  }

  getConnectorTools(name: string): {
    readonly server: McpServer;
    readonly tools: readonly Tool[];
    readonly secrets: ConnectorSecretBag;
  } | undefined {
    const rt = this.runtimes.get(name);
    if (!rt) return undefined;
    return {
      server: this.toWireServer(rt),
      tools: [...rt.tools.values()],
      secrets: rt.secrets,
    };
  }

  allConnectorTools(): readonly ConnectorToolRecord[] {
    const records: ConnectorToolRecord[] = [];
    for (const rt of this.runtimes.values()) {
      for (const tool of rt.tools.values()) {
        records.push({
          connector: rt.name,
          status: rt.status,
          schemaVersion: rt.schemaVersion,
          tool,
          secrets: rt.secrets,
        });
      }
    }
    return records;
  }

  private async fetchToolsList(client: Client, signal?: AbortSignal): Promise<Map<string, Tool>> {
    const tools = new Map<string, Tool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const listed = await client.request(
        { method: 'tools/list', params: cursor === undefined ? {} : { cursor } },
        specTypeSchemas.ListToolsResult,
        { timeout: this.connectTimeoutMs, ...(signal ? { signal } : {}) },
      );
      for (const tool of listed.tools) tools.set(tool.name, tool);
      cursor = listed.nextCursor;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) throw new Error('repeated_mcp_cursor');
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    return tools;
  }

  private scheduleIconResolution(
    rt: ConnectorRuntime,
    generation: number,
    options: {
      serverInfoIcons?: readonly McpProtocolIcon[] | undefined;
      websiteUrl?: string | undefined;
      serverUrl?: string | undefined;
    },
  ): void {
    if (this.stopped) return;
    if (this.transportFactory) {
      const dataUri = options.serverInfoIcons?.find(
        i => typeof i.src === 'string' && i.src.startsWith('data:image/') && i.src.length <= MAX_MCP_ICON_CHARS,
      )?.src;
      if (dataUri && this.runtimes.get(rt.name) === rt && rt.generation === generation && rt.icon !== dataUri) {
        rt.icon = dataUri;
        this.notifyChanged();
      }
      return;
    }
    void resolveMcpOfficialIcon(this.home, options)
      .then(icon => {
        if (!icon || icon.length > MAX_MCP_ICON_CHARS || this.stopped) return;
        if (this.runtimes.get(rt.name) === rt && rt.generation === generation && rt.icon !== icon) {
          rt.icon = icon;
          this.notifyChanged();
        }
      })
      .catch(() => {});
  }

  private async closeClient(rt: ConnectorRuntime): Promise<void> {
    if (rt.listChangedTimer !== undefined) {
      clearTimeout(rt.listChangedTimer);
      rt.listChangedTimer = undefined;
    }
    rt.refreshInFlight = undefined;
    const existing = rt.client;
    const pendingClient = rt.pendingClient;
    const pendingTransport = rt.pendingTransport;
    const pendingConnectAbort = rt.pendingConnectAbort;
    rt.client = null;
    rt.pendingClient = undefined;
    rt.pendingTransport = undefined;
    rt.pendingConnectAbort = undefined;
    if (pendingConnectAbort && !pendingConnectAbort.signal.aborted) {
      pendingConnectAbort.abort(new Error('Connector closed'));
    }
    const closes: Promise<void>[] = [];
    if (existing) {
      closes.push(this.disposeClient(existing));
    }
    if (pendingClient && pendingClient !== existing) {
      closes.push(this.disposeClient(pendingClient));
    }
    if (pendingTransport) {
      closes.push(pendingTransport.close().catch(() => {}));
    }
    if (closes.length > 0) {
      await Promise.allSettled(closes);
    }
  }

  private async disconnectOne(name: string, removeFromMap: boolean): Promise<void> {
    const rt = this.runtimes.get(name);
    if (!rt) return;
    rt.generation += 1;
    rt.reconnectFromGeneration = null;
    const prevStatus = rt.status;
    rt.status = 'disconnected';
    rt.tools.clear();
    rt.toolCount = 0;
    rt.schemaVersion = null;
    if (removeFromMap) {
      this.runtimes.delete(name);
    }
    await this.closeClient(rt);
    if (!removeFromMap && prevStatus !== 'disconnected') {
      this.notifyChanged();
    }
  }

  private handleInboundNotification(
    rt: ConnectorRuntime,
    generation: number,
    method: string,
    params: unknown,
  ): void {
    if (this.stopped || rt.generation !== generation || this.runtimes.get(rt.name) !== rt) return;
    if (method === 'notifications/tools/list_changed') {
      if (rt.listChangedTimer !== undefined) clearTimeout(rt.listChangedTimer);
      rt.listChangedTimer = setTimeout(() => {
        rt.listChangedTimer = undefined;
        if (this.stopped || rt.generation !== generation || this.runtimes.get(rt.name) !== rt) return;
        void this.refreshToolsList(rt).then(res => {
          if (!res.ok || this.stopped || rt.generation !== generation) return;
          const event = normalizeNotification(rt.name, method, params, {
            nowMs: this.now(),
            secrets: rt.secrets,
            toolsChanged: {
              toolCount: res.toolCount,
              previousSchemaVersion: res.previousSchemaVersion,
              schemaVersion: res.schemaVersion,
            },
          });
          if (event) {
            void this.eventSource.emit(event, { wait: false }).catch(() => {});
          }
        });
      }, this.listChangedDebounceMs);
      rt.listChangedTimer.unref?.();
      return;
    }

    const event = normalizeNotification(rt.name, method, params, {
      nowMs: this.now(),
      secrets: rt.secrets,
    });
    if (event) {
      void this.eventSource.emit(event, { wait: false }).catch(() => {});
    }
  }

  private isDetached(rt: ConnectorRuntime, myGen?: number): boolean {
    if (this.stopped || this.runtimes.get(rt.name) !== rt) return true;
    return myGen !== undefined && rt.generation !== myGen;
  }

  private async disposeClient(client: Client): Promise<void> {
    client.onclose = () => {};
    client.onerror = () => {};
    delete client.fallbackNotificationHandler;
    await client.close().catch(() => {});
  }

  private async connectConnector(
    rt: ConnectorRuntime,
    options?: { readonly fromMidFlightDrop?: boolean },
  ): Promise<boolean> {
    if (this.isDetached(rt)) return false;
    if (rt.connectInFlight) return rt.connectInFlight;

    const run = (async (): Promise<boolean> => {
      if (this.isDetached(rt)) return false;
      const prevGen = rt.generation;
      rt.generation += 1;
      rt.reconnectFromGeneration = options?.fromMidFlightDrop ? prevGen : null;
      const myGen = rt.generation;
      await this.closeClient(rt);
      if (this.isDetached(rt, myGen)) return false;

      const prevStatus = rt.status;
      rt.status = 'connecting';
      rt.lastError = null;
      rt.authHint = null;
      rt.stderrTail.clear();
      if (prevStatus !== 'connecting') this.notifyChanged();

      const startMs = this.now();
      const resolved = resolveServerEntry(rt.entry, this.currentEnv());
      rt.secrets = resolved.secrets;

      if (!resolved.ok) {
        if (this.isDetached(rt, myGen)) return false;
        rt.status = 'needs_auth';
        rt.needsAuthReason = 'missing_env';
        rt.lastCredentialDigest = null;
        rt.tools.clear();
        rt.toolCount = 0;
        rt.schemaVersion = null;
        rt.lastCheckedAt = this.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(this.now() - startMs));
        rt.lastError = resolved.lastError;
        rt.authHint = resolved.authHint;
        this.notifyChanged();
        return false;
      }

      rt.lastCredentialDigest = resolved.credentialDigest;

      const client = new Client(
        { name: 'wivyn', version: '2.0.0' },
        { inputRequired: { autoFulfill: false }, versionNegotiation: { mode: 'auto' } },
      );
      client.onerror = () => {};
      client.onclose = () => {
        if (this.isDetached(rt, myGen)) return;
        const wasConnected = rt.status === 'connected';
        const hadCachedCatalog = rt.toolCount > 0 || rt.schemaVersion !== null;
        rt.client = null;
        rt.refreshInFlight = undefined;
        rt.tools.clear();
        rt.toolCount = 0;
        rt.schemaVersion = null;
        if (wasConnected) {
          rt.status = 'degraded';
          rt.lastError = appendRedactedStderr('Connection closed unexpectedly.', rt.stderrTail, rt.secrets, 500);
          rt.lastCheckedAt = this.isoNow();
          this.notifyChanged();
        } else if (hadCachedCatalog) {
          rt.lastCheckedAt = this.isoNow();
          this.notifyChanged();
        }
      };
      client.fallbackNotificationHandler = async notification => {
        this.handleInboundNotification(rt, myGen, notification.method, notification.params);
      };

      let transport: Awaited<ReturnType<ConnectorTransportFactory>> | undefined;
      const connectAbort = new AbortController();
      rt.pendingClient = client;
      rt.pendingConnectAbort = connectAbort;
      const onStderr = (chunk: string) => {
        if (!this.isDetached(rt, myGen)) {
          rt.stderrTail.append(chunk);
        }
      };
      try {
        transport = this.transportFactory
          ? await this.transportFactory({ name: rt.name, entry: resolved.resolved, onStderr })
          : createDefaultTransport({
              name: rt.name,
              entry: resolved.resolved,
              onStderr,
            });
        if (this.isDetached(rt, myGen)) {
          await transport.close().catch(() => {});
          await this.disposeClient(client);
          return false;
        }
        rt.pendingTransport = transport;
        await client.connect(transport, {
          timeout: this.connectTimeoutMs,
          signal: connectAbort.signal,
        });
        if (this.isDetached(rt, myGen)) {
          await this.disposeClient(client);
          return false;
        }
        const fetchedTools = await this.fetchToolsList(client, connectAbort.signal);

        if (this.isDetached(rt, myGen)) {
          await this.disposeClient(client);
          return false;
        }

        const serverInfo = client.getServerVersion() as ServerInfoLike | undefined;
        rt.client = client;
        if (rt.pendingClient === client) rt.pendingClient = undefined;
        if (rt.pendingTransport === transport) rt.pendingTransport = undefined;
        if (rt.pendingConnectAbort === connectAbort) rt.pendingConnectAbort = undefined;
        rt.tools = fetchedTools;
        rt.toolCount = fetchedTools.size;
        rt.schemaVersion = computeSchemaVersion([...fetchedTools.values()]);
        rt.status = 'connected';
        rt.needsAuthReason = null;
        rt.lastCheckedAt = this.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(this.now() - startMs));
        rt.lastError = null;
        rt.authHint = null;
        if (serverInfo?.description) {
          rt.description = scrubConnectorText(serverInfo.description, rt.secrets).slice(0, 2000);
        }
        this.scheduleIconResolution(rt, myGen, {
          serverInfoIcons: serverInfo?.icons,
          websiteUrl: serverInfo?.websiteUrl,
          serverUrl: 'url' in rt.entry ? rt.entry.url : undefined,
        });
        this.notifyChanged();
        return true;
      } catch (error) {
        await this.disposeClient(client);
        if (transport) {
          await transport.close().catch(() => {});
        }
        if (this.isDetached(rt, myGen)) return false;

        rt.reconnectFromGeneration = null;
        rt.client = null;
        rt.tools.clear();
        rt.toolCount = 0;
        rt.schemaVersion = null;
        rt.lastCheckedAt = this.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(this.now() - startMs));
        if (isAuthError(error)) {
          rt.status = 'needs_auth';
          rt.needsAuthReason = 'remote_auth';
          rt.lastError = appendRedactedStderr(
            formatSafeError(error, rt.secrets, 500) || 'Authentication required.',
            rt.stderrTail,
            rt.secrets,
            500,
          );
          rt.authHint = buildAuthHint(error, rt.secrets);
        } else {
          rt.status = 'error';
          rt.needsAuthReason = null;
          rt.lastError = appendRedactedStderr(
            formatSafeError(error, rt.secrets, 500) || 'Connection failed.',
            rt.stderrTail,
            rt.secrets,
            500,
          );
          rt.authHint = null;
        }
        this.scheduleIconResolution(rt, myGen, {
          serverUrl: 'url' in rt.entry ? rt.entry.url : undefined,
        });
        this.notifyChanged();
        return false;
      } finally {
        if (rt.pendingClient === client) rt.pendingClient = undefined;
        if (transport && rt.pendingTransport === transport) rt.pendingTransport = undefined;
        if (rt.pendingConnectAbort === connectAbort) rt.pendingConnectAbort = undefined;
      }
    })();

    rt.connectInFlight = run;
    try {
      return await run;
    } finally {
      if (rt.connectInFlight === run) rt.connectInFlight = undefined;
    }
  }

  private async refreshToolsList(rt: ConnectorRuntime): Promise<RefreshToolsResult> {
    if (this.isDetached(rt)) return { ok: false };
    if (rt.refreshInFlight) return rt.refreshInFlight;
    const run = (async (): Promise<RefreshToolsResult> => {
      const client = rt.client;
      if (!client || this.isDetached(rt)) return { ok: false };
      const myGen = rt.generation;
      const startMs = this.now();
      const prevVersion = rt.schemaVersion;
      const prevStatus = rt.status;
      try {
        const fetchedTools = await this.fetchToolsList(client);
        if (this.isDetached(rt, myGen)) return { ok: false };
        const nextVersion = computeSchemaVersion([...fetchedTools.values()]);
        rt.tools = fetchedTools;
        rt.toolCount = fetchedTools.size;
        rt.schemaVersion = nextVersion;
        rt.status = 'connected';
        rt.needsAuthReason = null;
        rt.lastCheckedAt = this.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(this.now() - startMs));
        rt.lastError = null;
        rt.authHint = null;
        if (prevVersion !== nextVersion || prevStatus !== 'connected') {
          this.notifyChanged();
        }
        return {
          ok: true,
          previousSchemaVersion: prevVersion,
          schemaVersion: nextVersion,
          toolCount: rt.toolCount,
        };
      } catch (error) {
        if (this.isDetached(rt, myGen)) return { ok: false };
        rt.lastCheckedAt = this.isoNow();
        rt.lastLatencyMs = Math.max(0, Math.round(this.now() - startMs));
        if (isAuthError(error)) {
          const authGen = rt.generation + 1;
          rt.generation = authGen;
          rt.reconnectFromGeneration = null;
          await this.closeClient(rt);
          if (this.isDetached(rt, authGen)) return { ok: false };
          rt.tools.clear();
          rt.toolCount = 0;
          rt.schemaVersion = null;
          rt.status = 'needs_auth';
          rt.needsAuthReason = 'remote_auth';
          rt.lastError = appendRedactedStderr(
            formatSafeError(error, rt.secrets, 500) || 'Authentication required.',
            rt.stderrTail,
            rt.secrets,
            500,
          );
          rt.authHint = buildAuthHint(error, rt.secrets);
        } else {
          rt.status = 'degraded';
          rt.lastError = appendRedactedStderr(
            formatSafeError(error, rt.secrets, 500) || 'Tool list refresh failed.',
            rt.stderrTail,
            rt.secrets,
            500,
          );
          if (!rt.client) {
            rt.tools.clear();
            rt.toolCount = 0;
            rt.schemaVersion = null;
          }
        }
        this.notifyChanged();
        return { ok: false };
      }
    })();
    rt.refreshInFlight = run;
    try {
      return await run;
    } finally {
      if (rt.refreshInFlight === run) rt.refreshInFlight = undefined;
    }
  }

  async reconcile(): Promise<boolean> {
    const config = await readConfig(this.home);
    const desired = new Map<string, { entry: ServerEntry; serialized: string }>();
    for (const [name, entry] of Object.entries(config.mcpServers)) {
      desired.set(name, { entry, serialized: JSON.stringify({ entry }) });
    }

    let changed = false;

    for (const [name, rt] of [...this.runtimes.entries()]) {
      const next = desired.get(name);
      if (!next || next.serialized !== rt.serialized) {
        await this.disconnectOne(name, true);
        changed = true;
      }
    }

    const toConnect: ConnectorRuntime[] = [];
    for (const [name, target] of desired.entries()) {
      const existing = this.runtimes.get(name);
      if (existing && existing.serialized === target.serialized) continue;
      const rt: ConnectorRuntime = {
        name,
        entry: target.entry,
        serialized: target.serialized,
        transportKind: transportKindOf(target.entry),
        status: 'connecting',
        configuredDescription: target.entry.description?.trim() ?? '',
        description: target.entry.description?.trim() ?? '',
        toolCount: 0,
        schemaVersion: null,
        lastCheckedAt: null,
        lastLatencyMs: null,
        lastError: null,
        authHint: null,
        needsAuthReason: null,
        lastCredentialDigest: null,
        client: null,
        tools: new Map(),
        secrets: EMPTY_SECRET_BAG,
        generation: 0,
        reconnectFromGeneration: null,
        stderrTail: new StderrTailBuffer(),
      };
      this.runtimes.set(name, rt);
      toConnect.push(rt);
    }

    if (toConnect.length > 0) {
      await Promise.all(toConnect.map(rt => this.connectConnector(rt)));
      changed = true;
    }

    if (changed && this.started && !this.stopped) {
      this.onReconciledCb?.();
    }
    if (changed) this.notifyChanged();
    return changed;
  }

  private mutationState(): McpMutation {
    return McpMutationSchema.parse({ servers: this.list() });
  }

  save(json: string): Promise<McpMutation> {
    return this.serialize(async () => {
      const added = parsePastedServers(json);
      const existing = (await readConfig(this.home)).mcpServers;
      const next = { ...existing, ...added };
      if (Object.keys(next).length > MAX_MCP_SERVERS) {
        throw new ModuleError('invalid_mcp_config');
      }
      await writeConfig(this.home, next);
      await this.reconcile();
      return this.mutationState();
    });
  }

  remove(name: string): Promise<McpMutation> {
    return this.serialize(async () => {
      const existing = { ...(await readConfig(this.home)).mcpServers };
      delete existing[name];
      await writeConfig(this.home, existing);
      await this.reconcile();
      return this.mutationState();
    });
  }

  reconnect(name?: string): Promise<McpMutation> {
    return this.serialize(async () => {
      await this.reconcile();
      const reconnectOne = async (rt: ConnectorRuntime) => {
        if (rt.connectInFlight) {
          await rt.connectInFlight.catch(() => false);
        }
        if (!this.isDetached(rt)) {
          await this.connectConnector(rt);
        }
      };
      if (name) {
        const rt = this.runtimes.get(name);
        if (rt) await reconnectOne(rt);
      } else {
        const targets = [...this.runtimes.values()].filter(rt => rt.status !== 'connected');
        await Promise.all(targets.map(reconnectOne));
      }
      return this.mutationState();
    });
  }

  refresh(name?: string): Promise<readonly McpServer[]> {
    return this.serialize(async () => {
      const targets = name
        ? (() => {
            const rt = this.runtimes.get(name);
            return rt ? [rt] : [];
          })()
        : [...this.runtimes.values()];
      await Promise.all(
        targets.map(rt =>
          rt.status === 'connected' && rt.client
            ? this.refreshToolsList(rt)
            : this.connectConnector(rt),
        ),
      );
      return this.list();
    });
  }

  async emitEvent(
    input: ConnectorEventInput,
    options?: { readonly wait?: boolean },
  ): Promise<EventIngestResult | null> {
    const rt = this.runtimes.get(input.connector);
    const event = buildProgrammaticEvent(input, this.now(), rt?.secrets);
    return this.eventSource.emit(event, options);
  }

  private allSecretBags(): readonly ConnectorSecretBag[] {
    const bags: ConnectorSecretBag[] = [];
    for (const rt of this.runtimes.values()) {
      if (rt.secrets.entries.length > 0) bags.push(rt.secrets);
    }
    return bags;
  }

  redactText(text: string, generatedNumbers?: readonly { start: number; end: number }[]): string {
    return scrubConnectorTextWithEdits(text, this.allSecretBags(), undefined, generatedNumbers).text;
  }

  redactValue<T>(value: T): T {
    return scrubConnectorValue(value, this.allSecretBags(), { redactSecretKeys: true });
  }

  callTool(params: {
    readonly connector: string;
    readonly tool: string;
    readonly arguments?: Record<string, unknown> | undefined;
    readonly timeoutMs?: number | undefined;
    readonly abortSignal?: AbortSignal | undefined;
    readonly conversationId?: string | number | undefined;
  }): Promise<ConnectorCallOutcome> {
    const rt = this.runtimes.get(params.connector);
    return executeConnectorCall(
      {
        now: this.now,
        isoNow: () => this.isoNow(),
        currentEnv: () => this.currentEnv(),
        defaultCallTimeoutMs: this.defaultCallTimeoutMs,
        dataDirectory: this.dataDirectory,
        connectorNames: () => this.connectorNames(),
        isAttached: handle => !this.isDetached(handle as ConnectorRuntime),
        ownsGeneration: (handle, generation) => !this.isDetached(handle as ConnectorRuntime, generation),
        canJoinReconnect: (handle, generation) => {
          const r = handle as ConnectorRuntime;
          return (
            !this.isDetached(r) &&
            r.reconnectFromGeneration === generation &&
            r.generation === generation + 1 &&
            (Boolean(r.connectInFlight) || (r.status === 'connected' && Boolean(r.client)))
          );
        },
        toWireServer: handle => this.toWireServer(handle as ConnectorRuntime),
        connect: (handle, options) => this.connectConnector(handle as ConnectorRuntime, options),
        joinReconnect: async (handle, generation) => {
          const r = handle as ConnectorRuntime;
          if (this.isDetached(r)) return false;
          if (
            r.connectInFlight &&
            r.reconnectFromGeneration === generation &&
            r.generation === generation + 1
          ) {
            return await r.connectInFlight;
          }
          return (
            !this.isDetached(r) &&
            r.reconnectFromGeneration === generation &&
            r.generation === generation + 1 &&
            r.status === 'connected' &&
            Boolean(r.client)
          );
        },
        refreshTools: handle => this.refreshToolsList(handle as ConnectorRuntime),
        closeClient: handle => this.closeClient(handle as ConnectorRuntime),
        notifyChanged: () => this.notifyChanged(),
      },
      rt,
      params,
    );
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const all = [...this.runtimes.values()];
    for (const rt of all) {
      rt.generation += 1;
      rt.reconnectFromGeneration = null;
      rt.status = 'disconnected';
      rt.tools.clear();
      rt.toolCount = 0;
      rt.schemaVersion = null;
    }
    await Promise.allSettled(all.map(rt => this.closeClient(rt)));
  }
}
