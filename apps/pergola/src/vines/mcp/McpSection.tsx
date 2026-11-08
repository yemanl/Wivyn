import { useEffect, useState } from 'react';
import type { McpServer } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import type { SettingsSectionProps } from '../types';
import { mcpClient } from './client';

const statusLabels: Record<McpServer['status'], string> = { connected: '已连接', failed: '失败' };

/** MCP: the servers in `~/.wivyn/mcp.json` and whether each connected. */
export function McpSection({ active }: SettingsSectionProps) {
  const [servers, setServers] = useState<McpServer[]>();
  const [error, setError] = useState('');
  async function load() {
    try { setServers(await mcpClient.list({})); setError(''); } catch { setError('MCP 服务器读取失败，请重试。'); }
  }
  useEffect(() => { if (active) void load(); }, [active]);
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-medium">MCP</h2>
      <p className="text-sm text-muted-foreground">MCP 服务器写在 ~/.wivyn/mcp.json，Heartwood 启动时自动连接，工具按需发现。</p>
      <Button variant="outline" onClick={() => void load()}>刷新 MCP</Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {servers?.map(server => (
        <div key={server.name} className="border-b py-3">
          <div className="flex justify-between text-sm"><span>{server.name}</span><span className="text-muted-foreground">{statusLabels[server.status]}</span></div>
          <p className="text-sm text-muted-foreground">{server.description}</p>
          {server.error && <p className="text-sm text-destructive">{server.error}</p>}
        </div>
      ))}
      {servers?.length === 0 && <p className="text-sm text-muted-foreground">尚无 MCP 服务器。</p>}
    </div>
  );
}
