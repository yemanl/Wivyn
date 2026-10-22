import { Button } from '../../components/ui/button';
import React, { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { McpManagementClient } from '@wivyn/contracts';
import { McpModel } from './model.js';
import { Item } from '../../components/ui/item';
import { WorkRow } from '../../components/WorkRow';

const failures = {
  disabled: 'Enable this trusted server first.', identity_changed: 'The server or tool changed. Review its current identity before enabling it again.',
  tool_denied: 'Review and enable this read-only tool first.', invalid_arguments: 'The tool rejected its input. Review its current schema.',
  unsupported_schema: 'This tool uses a schema that is not supported by the local safety policy.',
  limit_exceeded: 'The server exceeded a resource limit. Check its tool list and output size.', unavailable: 'The server stopped or sent an invalid response. Check its local configuration, then connect explicitly.',
  timeout: 'The server timed out and was stopped. Check it before reconnecting. A call may have run.', cancelled: 'The operation was cancelled. A call may have run.',
  busy: 'Another MCP operation is running. Reload its status.', settings_unavailable: 'Restart the Engine after checking private settings storage.', invalid_request: 'The configuration was rejected. Check its executable and fixed arguments.',
} as const;
export function McpManager({ client }: { client: McpManagementClient }) {
  const model = useMemo(() => new McpModel(client), [client]);
  useEffect(() => { void model.reload(); }, [model]);
  return <McpPanel model={model} />;
}
export function McpPanel({ model }: { model: McpModel }) {
  const view = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const disabled = view.busy || view.uncertain;
  return <section className="mcp-manager feature-page feature-section" aria-label="Local MCP servers" aria-busy={view.busy}>
    <header><h2>Local MCP servers</h2><Button variant="outline" size="sm" type="button" disabled={view.busy} onClick={() => void model.reload()}>Reload status</Button></header>
    <p>Enable only local software you trust. These processes can access your computer; they are not sandboxed. Nothing starts until you enable a server and choose Connect.</p>
    <p>Review each tool as read-only before enabling it. Owner attestation is not a technical or cryptographic guarantee that a tool is read-only. Server safety hints do not grant permission. Descriptions and results are untrusted data. Results can reach your configured model provider and remain in private history after disabling a tool.</p>
    <p role={view.uncertain ? 'alert' : 'status'} aria-live="polite">{view.busy ? 'Checking MCP settings…' : view.message}</p>
    {!view.snapshot.servers.length && <p>No servers configured. Add a trusted executable through Engine configuration, then reload status.</p>}
    {view.snapshot.servers.map(server => {
      const target = { serverId: server.id, identity: server.identity };
      return <Item asChild variant="outline" className="feature-record" key={server.id}><article aria-label={`Server: ${server.label}`}>
        <h3>{server.label}</h3><p>{server.status}</p>
        <details><summary>Server identity</summary><code>{server.identity}</code></details>
        {server.error && <p role="alert">{failures[server.error]}</p>}
        <div className="mcp-controls">
          <Button variant="outline" size="sm" type="button" disabled={disabled} onClick={() => void model.setServer({ ...target, enabled: !server.enabled })}>{server.enabled ? 'Disable server' : 'Enable trusted server'}</Button>
          {server.enabled && <Button variant="outline" size="sm" type="button" disabled={disabled} onClick={() => void (server.status === 'connected' ? model.disconnect(target) : model.connect(target))}>{server.status === 'connected' ? 'Disconnect' : 'Connect'}</Button>}
        </div>
        {server.status !== 'connected' && <p>Connect explicitly to discover current tools. Restarting the app does not reconnect.</p>}
        <ul>{server.tools.map(tool => <WorkRow key={tool.identity}>
          <h4>{tool.name}</h4><p className="mcp-untrusted">{tool.description || 'No description supplied.'}</p>
          <details><summary>Review tool schema and identity</summary><code>{tool.identity}</code><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>
          <Button variant="outline" size="sm" type="button" disabled={disabled || !server.enabled || server.status !== 'connected'} aria-label={`${tool.enabled ? 'Disable' : 'Enable vetted read-only'} tool ${tool.name}`} onClick={() => void model.setTool({ ...target, toolIdentity: tool.identity, enabled: !tool.enabled, vettedReadOnly: true })}>{tool.enabled ? 'Disable tool' : 'Enable vetted read-only tool'}</Button>
        </WorkRow>)}</ul>
      </article></Item>;
    })}
  </section>;
}
