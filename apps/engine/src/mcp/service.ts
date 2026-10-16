import { Client, specTypeSchemas, type Tool } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { McpCallResultSchema, McpListResultSchema, McpCallSchema, McpServerDecisionSchema, McpToolDecisionSchema, McpSnapshotSchema, type McpCall, type McpManagementClient, type McpSnapshot, type McpServerDecision, type McpToolDecision } from '@wivyn/contracts';
import { boundedJson, checkConfig, codeOf, fail, fingerprint, LIMITS, McpError, sanitize, serverIdentity, type CheckedConfig, type McpServerConfig } from './policy.js';
import { compileSchema } from './schema.js';
import { validateSettings, type McpSettings, type McpSettingsPort } from './settings.js';
import { SafeStdioTransport } from './transport.js';

type Server = { config: CheckedConfig; identity: string; client?: Client; transport?: SafeStdioTransport; tools: Tool[]; status: 'disabled' | 'disconnected' | 'connected' | 'failed'; error: ReturnType<typeof codeOf> | null };
const connectionInput = McpServerDecisionSchema.omit({ enabled: true });
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  boundedJson(value, LIMITS.inputBytes);
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : fail('invalid_request');
}
export interface McpModelPort {
  listTools(signal?: AbortSignal, permissions?: readonly string[]): Promise<object>;
  call(input: McpCall, signal?: AbortSignal): Promise<object>;
}
/** One service per Engine. No timers, reconnect loops, eager spawn or model-facing management. */
export class McpService implements McpManagementClient, McpModelPort {
  private busy = false;
  private closed = false;
  private poisoned = false;
  private constructor(private readonly servers: Server[], private settings: McpSettings,
    private readonly persistence: McpSettingsPort, private readonly secrets: readonly string[]) {}
  static async open(configs: readonly McpServerConfig[], persistence: McpSettingsPort, secrets: readonly string[] = []) {
    if (configs.length > LIMITS.servers || process.platform === 'win32') return fail('invalid_request');
    const settings = validateSettings(await persistence.load().catch(() => fail('settings_unavailable')));
    const servers: Server[] = [];
    for (const input of configs) {
      const config = checkConfig(input);
      if (servers.some(s => s.config.id === config.id)) return fail('invalid_request');
      let identity: string; let error: 'identity_changed' | null = null;
      try { identity = await serverIdentity(config); } catch { identity = fingerprint({ unavailable: config }); error = 'identity_changed'; }
      servers.push({ config, identity, tools: [], status: error ? 'failed' : 'disconnected', error });
    }
    return new McpService(servers, settings, persistence, [...secrets]);
  }
  /** Read before configuring/resuming native work, including when configs are removed. */
  requiresPrivateTransport() { return this.settings.privateHistory || this.servers.length > 0; }
  private grant(s: Server) { return this.settings.servers.find(g => g.id === s.config.id && g.identity === s.identity); }
  private server(id: string, identity?: string) {
    const s = this.servers.find(s => s.config.id === id);
    if (!s) return fail('tool_denied');
    if (identity !== undefined && identity !== s.identity) return fail('identity_changed');
    return s;
  }
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.closed || this.poisoned) return fail('settings_unavailable');
    if (this.busy) return fail('busy');
    this.busy = true;
    try { return await fn(); } catch (error) { throw new McpError(codeOf(error)); } finally { this.busy = false; }
  }
  private async save(next: McpSettings) {
    try { await this.persistence.save(validateSettings(next)); this.settings = structuredClone(next); }
    catch {
      this.poisoned = true;
      await Promise.all(this.servers.map(s => this.stop(s)));
      return fail('settings_unavailable');
    }
  }
  async snapshot(): Promise<McpSnapshot> {
    if (this.poisoned || this.closed) return fail('settings_unavailable');
    const snapshot = { servers: this.servers.map(s => {
      const grant = this.grant(s);
      return { id: s.config.id, identity: s.identity, label: sanitize(s.config.label, this.secrets), enabled: grant?.enabled === true,
        status: !grant?.enabled ? 'disabled' as const : s.status, error: s.error,
        tools: s.tools.map(t => ({ name: t.name, identity: fingerprint(t), description: sanitize(t.description ?? '', this.secrets).slice(0, 1200),
          inputSchema: this.publicSchema(t.inputSchema), enabled: grant?.enabled === true && grant.tools.includes(fingerprint(t)) })) };
    }) };
    boundedJson(snapshot, LIMITS.outputBytes);
    return McpSnapshotSchema.parse(snapshot);
  }
  private publicSchema(schema: Tool['inputSchema']) {
    // This projection is untrusted display data; validation always uses the original approved schema.
    const text = sanitize(JSON.stringify(schema), this.secrets);
    try { return JSON.parse(text) as Record<string, unknown>; } catch { return fail('unsupported_schema'); }
  }
  async setServer(input: McpServerDecision) {
    return this.exclusive(async () => {
      const decision = parse(McpServerDecisionSchema, input);
      const s = this.server(decision.serverId, decision.identity);
      if (decision.enabled && await serverIdentity(s.config) !== s.identity) return fail('identity_changed');
      const next = structuredClone(this.settings);
      let grant = next.servers.find(g => g.id === s.config.id);
      if (!grant || grant.identity !== s.identity) {
        if (grant) next.servers.splice(next.servers.indexOf(grant), 1);
        grant = { id: s.config.id, identity: s.identity, enabled: false, tools: [] }; next.servers.push(grant);
      }
      grant.enabled = decision.enabled; next.privateHistory = true;
      await this.save(next);
      if (!decision.enabled) await this.stop(s);
      return this.snapshot();
    });
  }
  async setTool(input: McpToolDecision) {
    return this.exclusive(async () => {
      const decision = parse(McpToolDecisionSchema, input);
      const s = this.server(decision.serverId, decision.identity);
      const current = this.grant(s);
      if (!current) return fail('disabled');
      if (decision.enabled) {
        if (!current.enabled || s.status !== 'connected') return fail('disabled');
        await this.discover(s);
        const tool = s.tools.find(t => fingerprint(t) === decision.toolIdentity);
        if (!tool) return fail('identity_changed');
        compileSchema(tool.inputSchema);
      }
      const next = structuredClone(this.settings);
      const grant = next.servers.find(g => g.id === s.config.id)!;
      grant.tools = grant.tools.filter(id => id !== decision.toolIdentity);
      if (decision.enabled) grant.tools.push(decision.toolIdentity);
      await this.save(next);
      return this.snapshot();
    });
  }
  async connect(input: { serverId: string; identity: string }) {
    return this.exclusive(async () => {
      const decision = parse(connectionInput, input);
      const s = this.server(decision.serverId, decision.identity);
      if (!this.grant(s)?.enabled) return fail('disabled');
      if (s.client && s.status === 'connected') return this.snapshot();
      await this.stop(s);
      if (await serverIdentity(s.config) !== s.identity) return fail('identity_changed');
      // Persist privacy before spawning even if the connection subsequently fails.
      await this.save({ ...this.settings, privateHistory: true });
      if (this.closed) return fail('unavailable');
      const transport = new SafeStdioTransport(s.config);
      const client = new Client({ name: 'wivyn', version: '0.0.0' }, {
        versionNegotiation: { mode: { pin: '2026-07-28' } }, inputRequired: { autoFulfill: false }, listMaxPages: 1,
      });
      s.transport = transport; s.client = client;
      client.onclose = () => { s.status = 'disconnected'; s.tools = []; };
      client.onerror = () => {}; // Raw SDK/server diagnostics never leave Engine.
      try {
        await this.deadline(s, () => client.connect(transport, { timeout: LIMITS.timeoutMs }));
        if (!client.getServerCapabilities()?.tools || client.getNegotiatedProtocolVersion() !== '2026-07-28') return fail('unavailable');
        await this.discover(s); s.status = 'connected'; s.error = null;
      } catch (error) {
        await this.stop(s); s.status = 'failed'; s.error = codeOf(error);
      }
      return this.snapshot();
    });
  }
  async disconnect(input: { serverId: string; identity: string }) {
    return this.exclusive(async () => {
      const d = parse(connectionInput, input); await this.stop(this.server(d.serverId, d.identity)); return this.snapshot();
    });
  }
  private async discover(s: Server, signal?: AbortSignal) {
    if (signal?.aborted) return fail('cancelled');
    if (!s.client || s.status === 'disconnected') {
      // A connecting client has status disconnected until its first discovery.
      if (!s.client?.getServerCapabilities()) return fail('unavailable');
    }
    if (await serverIdentity(s.config) !== s.identity) { await this.stop(s); return fail('identity_changed'); }
    try {
      const list = await this.deadline(s, () => s.client!.request({ method: 'tools/list', params: {} }, specTypeSchemas.ListToolsResult, { timeout: LIMITS.timeoutMs }), signal);
      boundedJson(list, LIMITS.wireBytes);
      if (list.nextCursor || list.tools.length > LIMITS.tools || new Set(list.tools.map(t => t.name)).size !== list.tools.length) return fail('limit_exceeded');
      for (const tool of list.tools) {
        if (sanitize(tool.name, this.secrets) !== tool.name || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) || (tool.description?.length ?? 0) > 1200) return fail('limit_exceeded');
        compileSchema(tool.inputSchema);
      }
      s.tools = list.tools;
    } catch (error) {
      await this.stop(s); s.status = 'failed'; s.error = codeOf(error); throw new McpError(s.error);
    }
  }
  async listTools(signal?: AbortSignal, permissions?: readonly string[]): Promise<object> {
    return this.exclusive(async () => {
      const tools = [];
      for (const s of this.servers) {
        const grant = this.grant(s);
        if (!grant?.enabled || s.status !== 'connected') continue;
        if (permissions !== undefined && !grant.tools.some(t => permissions.includes(`mcp:${s.config.id}:${s.identity}:${t}`))) continue;
        await this.discover(s, signal);
        for (const tool of s.tools) if (grant.tools.includes(fingerprint(tool)) && (permissions === undefined || permissions.includes(`mcp:${s.config.id}:${s.identity}:${fingerprint(tool)}`))) tools.push({ serverId: s.config.id, toolIdentity: fingerprint(tool), name: tool.name,
          description: sanitize(tool.description ?? '', this.secrets), inputSchema: this.publicSchema(tool.inputSchema) });
      }
      const result = { untrusted: true, tools }; boundedJson(result, LIMITS.outputBytes); return McpListResultSchema.parse(result);
    });
  }
  async call(input: McpCall, signal?: AbortSignal): Promise<object> {
    return this.exclusive(async () => {
      const request = parse(McpCallSchema, input);
      const s = this.server(request.serverId);
      const grant = this.grant(s);
      if (!grant?.enabled) return fail('disabled');
      if (!grant.tools.includes(request.toolIdentity)) return fail('tool_denied');
      if (s.status !== 'connected') return fail('unavailable');
      await this.discover(s, signal);
      const tool = s.tools.find(t => fingerprint(t) === request.toolIdentity);
      if (!tool) return fail('identity_changed');
      if (this.closed) return fail('unavailable');
      if (!compileSchema(tool.inputSchema)(request.arguments)) return fail('invalid_arguments');
      // Raw SDK request avoids callTool's definition refresh/retry and any task/elicitation loops.
      const result = await this.deadline(s, () => s.client!.request({ method: 'tools/call', params: { name: tool.name, arguments: request.arguments } }, specTypeSchemas.CallToolResult, { timeout: LIMITS.timeoutMs }), signal);
      try {
        boundedJson(result, LIMITS.outputBytes - 1024);
        if (!Array.isArray(result.content) || result.content.length > 32 || result.content.some(c => c.type !== 'text')) return fail('unavailable');
        const output = { untrusted: true, isError: result.isError === true, content: result.content.map(c => ({ type: 'text', text: sanitize((c as { text: string }).text, this.secrets) })) };
        boundedJson(output, LIMITS.outputBytes); return McpCallResultSchema.parse(output);
      } catch (error) {
        await this.stop(s); s.status = 'failed'; s.error = codeOf(error); throw new McpError(s.error);
      }
    });
  }
  private async deadline<T>(s: Server, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return fail('cancelled');
    let timer: ReturnType<typeof setTimeout> | undefined; let abort: (() => void) | undefined;
    try {
      return await Promise.race([fn(), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new McpError('timeout')), LIMITS.timeoutMs);
        abort = () => reject(new McpError('cancelled')); signal?.addEventListener('abort', abort, { once: true });
      })]);
    } catch (error) {
      await this.stop(s); s.status = 'failed'; s.error = codeOf(error); throw new McpError(s.error);
    } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort); }
  }
  private async stop(s: Server) {
    const client = s.client; const transport = s.transport;
    delete s.client; delete s.transport; s.tools = []; s.status = 'disconnected';
    await transport?.close();
    await client?.close().catch(() => {});
  }
  async close() { this.closed = true; await Promise.all(this.servers.map(s => this.stop(s))); }
}
