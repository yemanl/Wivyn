import { McpSnapshotSchema, type McpManagementClient, type McpSnapshot, type McpServerDecision, type McpToolDecision } from '../../../../../packages/contracts/src/mcp.js';

export type McpView = { snapshot: McpSnapshot; busy: boolean; uncertain: boolean; message: string };
/** No optimistic permission changes or automatic retry of ambiguous owner commands. */
export class McpModel {
  private value: McpView = { snapshot: { servers: [] }, busy: false, uncertain: false, message: '' };
  private listeners = new Set<() => void>();
  constructor(private readonly client: McpManagementClient) {}
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<McpView>) { this.value = { ...this.value, ...patch }; this.listeners.forEach(fn => fn()); }
  private async run(operation: () => Promise<McpSnapshot>, mutation: boolean) {
    if (this.value.busy || (mutation && this.value.uncertain)) return;
    this.update({ busy: true, message: '' });
    try {
      const snapshot = McpSnapshotSchema.parse(await operation());
      // Client must already enforce wire bytes; keep the standalone component bounded too.
      if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 48_000) throw new Error();
      this.update({ snapshot, uncertain: false, message: 'Settings refreshed.' });
    } catch {
      this.update({ uncertain: true, message: 'Could not verify MCP settings. Reload status before making another change. Check the configured executable and Engine connection.' });
    } finally { this.update({ busy: false }); }
  }
  reload = () => this.run(() => this.client.snapshot(), false);
  setServer = (input: McpServerDecision) => this.run(() => this.client.setServer(input), true);
  setTool = (input: McpToolDecision) => this.run(() => this.client.setTool(input), true);
  connect = (input: { serverId: string; identity: string }) => this.run(() => this.client.connect(input), true);
  disconnect = (input: { serverId: string; identity: string }) => this.run(() => this.client.disconnect(input), true);
}
