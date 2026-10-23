import type { McpErrorCode, McpSnapshot, McpTool } from '@wivyn/accord';
import { Cpu, Eye, Hand, Loader, RotateCcw, Server, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import type { ConfirmationModel } from '@/confirmation/model';
import { bridge } from '@/lib/bridge';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { mcpError, mcpStatus } from './describe';
import { Code, Details, Dot, Facts, Fingerprint, Note, Reveal, toneText } from './parts';
import { SchemaView } from './SchemaView';
import { useSettingsView } from './settings-store';
import { Loading } from './SkillsSection';
import { report, useLane } from './use-settings';
import type { WriteOutcome } from './write-lane';

type ServerView = McpSnapshot['servers'][number];
type Asking = { kind: 'server'; serverId: string } | { kind: 'tool'; serverId: string; toolIdentity: string } | null;

const facts = [
  { icon: Cpu, text: '本地进程，不在沙箱中', hint: '服务器以你的用户身份运行，能访问你的电脑。只信任你自己安装、了解的程序。' },
  { icon: Hand, text: '只在你点连接时启动', hint: '不会自动连接；重启 Wivyn 后也不会自动重连。' },
  { icon: Eye, text: '逐个工具授权', hint: '「只读」是你的判断，不是技术保证；服务器的说明和提示都不算授权。调用结果会发给模型服务，并留在对话历史里。' },
];
// The Engine answered these: nothing ambiguous happened on the way.
const refusals = new Set<string>(Object.keys(mcpError));

type Props = { read: BridgeRead<McpSnapshot>; reload: () => void; replace: (value: McpSnapshot) => void; writable: boolean };

/** Local MCP servers: trust, connect, and grant each tool, always bound to the identity on screen. */
export function McpSection({ read, reload, replace, writable }: Props) {
  const { open, toggle } = useSettingsView();
  const [lane, busy] = useLane(reload, refusals);
  const [asking, setAsking] = useState<Asking>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const settle = (outcome: WriteOutcome<McpSnapshot>) => {
    if (outcome.status === 'saved') replace(outcome.value);
    report(outcome, code => `${mcpError[code as McpErrorCode] ?? 'Heartwood 没有接受'}，已重新读取。`);
  };

  if (read.status !== 'ready') return <Loading read={read} label=" MCP " />;
  const { servers } = read.value;

  const trust = (server: ServerView, enabled: boolean) => {
    if (enabled) { setAsking({ kind: 'server', serverId: server.id }); toggle(`server/${server.id}`, true); return; }
    void lane.run(() => bridge().execution.mcp.setServer({ serverId: server.id, identity: server.identity, enabled: false })).then(settle);
  };
  const connection = async (server: ServerView) => {
    const target = { serverId: server.id, identity: server.identity };
    setConnecting(server.id);
    settle(await lane.run(() => server.status === 'connected' ? bridge().execution.mcp.disconnect(target) : bridge().execution.mcp.connect(target)));
    setConnecting(null);
  };
  const grant = (server: ServerView, tool: McpTool, enabled: boolean) => {
    if (enabled) { setAsking({ kind: 'tool', serverId: server.id, toolIdentity: tool.identity }); toggle(`tool/${server.id}/${tool.identity}`, true); return; }
    void lane.run(() => bridge().execution.mcp.setTool({ serverId: server.id, identity: server.identity, toolIdentity: tool.identity, enabled: false, vettedReadOnly: true })).then(settle);
  };
  // Approving sends the identities the card was shown with, so a changed program is refused by the Engine.
  const answer = (send: () => Promise<McpSnapshot>) => async (choice: 'approve' | 'deny') => {
    if (choice === 'approve') settle(await lane.run(send));
    setAsking(null);
  };

  return (
    <div className="flex flex-col gap-1 pt-4">
      <Facts items={facts} />
      {servers.length === 0 && (
        <p className="py-16 text-center text-sm text-subtle-foreground">还没有配置 MCP 服务器。在 Heartwood 配置里加上可信的本地程序。</p>
      )}
      {servers.length > 0 && (
        <RowGroup label="服务器" count={servers.length}>
          {servers.map(server => {
            const status = mcpStatus[server.status];
            const granted = server.tools.filter(tool => tool.enabled).length;
            const key = `server/${server.id}`;
            const askingServer = asking?.kind === 'server' && asking.serverId === server.id;
            return (
              <WorkRow
                key={server.id}
                icon={Server}
                iconTone={toneText[status.tone]}
                title={server.label || server.id}
                line={
                  <>
                    <Dot tone={status.tone} className="mr-1.5 align-middle" />
                    {[status.label, server.error && mcpError[server.error], server.tools.length > 0 && `${granted}/${server.tools.length} 个工具已授权`].filter(Boolean).join(' · ')}
                  </>
                }
                open={open.has(key)}
                onOpenChange={value => toggle(key, value)}
                control={
                  <>
                    {server.enabled && (
                      <Button variant="outline" size="xs" disabled={!writable || busy} onClick={() => void connection(server)}>
                        {connecting === server.id ? <Loader className="animate-spin" /> : server.status === 'failed' && <RotateCcw />}
                        {server.status === 'connected' ? '断开' : server.status === 'failed' ? '重连' : '连接'}
                      </Button>
                    )}
                    <Switch checked={server.enabled || askingServer} disabled={!writable || busy || askingServer} aria-label={`信任 ${server.label || server.id}`}
                      onCheckedChange={value => trust(server, value)} />
                  </>
                }
              >
                <div className="flex flex-col gap-3">
                  <Details rows={[['ID', <Code>{server.id}</Code>], ['程序指纹', <Fingerprint value={server.identity} />]]} />
                  {server.error === 'identity_changed' && (
                    <p className="text-xs text-destructive">程序或工具和你上次确认的不一样了。原来的信任和授权不会沿用，看过后重新确认。</p>
                  )}
                  {askingServer && (
                    <Reveal>
                      <ConfirmationCard key={server.identity} model={trustModel(server)}
                        onAnswer={answer(() => bridge().execution.mcp.setServer({ serverId: server.id, identity: server.identity, enabled: true }))} />
                    </Reveal>
                  )}
                  <Tools server={server} writable={writable && !busy} asking={asking} grant={grant} answer={answer} />
                </div>
              </WorkRow>
            );
          })}
        </RowGroup>
      )}
      {busy && <Note tone="live">正在等待 Heartwood…</Note>}
    </div>
  );
}

type ToolsProps = {
  server: ServerView;
  writable: boolean;
  asking: Asking;
  grant: (server: ServerView, tool: McpTool, enabled: boolean) => void;
  answer: (send: () => Promise<McpSnapshot>) => (choice: 'approve' | 'deny') => Promise<void>;
};

function Tools({ server, writable, asking, grant, answer }: ToolsProps) {
  const { open, toggle } = useSettingsView();
  const live = server.enabled && server.status === 'connected';
  if (server.tools.length === 0) {
    return <p className="text-xs text-subtle-foreground">{live ? '这个服务器没有提供工具。' : '连接后读取工具列表。'}</p>;
  }
  return (
    <section aria-label="工具" className="-mx-3 flex flex-col gap-1">
      <h3 className="px-3 text-xs font-medium text-subtle-foreground">工具{!live && <span className="font-normal"> · 连接后才能改授权</span>}</h3>
      <ul className="flex flex-col gap-0.5">
        {server.tools.map(tool => {
          const key = `tool/${server.id}/${tool.identity}`;
          const askingTool = asking?.kind === 'tool' && asking.toolIdentity === tool.identity && asking.serverId === server.id;
          return (
            <WorkRow
              key={tool.identity}
              icon={Wrench}
              iconTone={tool.enabled ? 'text-primary' : undefined}
              title={tool.name}
              line={open.has(key) ? (tool.enabled ? '已授权' : '未授权') : tool.description || '没有说明'}
              open={open.has(key)}
              onOpenChange={value => toggle(key, value)}
              control={<Switch size="sm" checked={tool.enabled || askingTool} disabled={!writable || !live || askingTool} aria-label={`授权 ${tool.name}`}
                onCheckedChange={value => grant(server, tool, value)} />}
            >
              <div className="flex flex-col gap-3">
                {tool.description && !askingTool && <p className="text-sm text-muted-foreground break-words whitespace-pre-wrap select-text">{tool.description}</p>}
                <Details rows={[['工具指纹', <Fingerprint value={tool.identity} />]]} />
                {/* The schema comes first: it is what the owner vouches for. */}
                <SchemaView schema={tool.inputSchema} />
                {askingTool && (
                  <Reveal>
                    <ConfirmationCard key={tool.identity} model={grantModel(server, tool)}
                      onAnswer={answer(() => bridge().execution.mcp.setTool({ serverId: server.id, identity: server.identity, toolIdentity: tool.identity, enabled: true, vettedReadOnly: true }))} />
                  </Reveal>
                )}
              </div>
            </WorkRow>
          );
        })}
      </ul>
    </section>
  );
}

const short = (hex: string) => `${hex.slice(0, 4)}·${hex.slice(4, 8)}…${hex.slice(-4)}`;

const trustModel = (server: ServerView): ConfirmationModel => ({
  source: 'MCP',
  title: `信任 ${server.label || server.id}`,
  summary: `${server.id} · 程序指纹 ${short(server.identity)}`,
  effects: [
    { sign: '+', text: '你点连接时，以你的用户身份启动这个本地程序' },
    { sign: '+', text: '它能访问你的电脑，不在沙箱中' },
  ],
  terms: ['只信任你自己安装、了解的程序。信任只对这个指纹有效，程序变了要重新确认。'],
  expiresAt: null, irreversible: false, approveLabel: '信任', denyLabel: '取消', status: 'pending',
});

const grantModel = (server: ServerView, tool: McpTool): ConfirmationModel => ({
  source: server.label || server.id,
  title: `授权 ${tool.name}`,
  summary: tool.description || '没有说明',
  effects: [
    { sign: '+', text: `Wivyn 可以调用 ${tool.name}` },
    { sign: '~', text: '调用结果会发给模型服务，并留在对话历史里' },
  ],
  terms: ['「只读」是你的判断，不是技术保证；服务器给出的提示不算授权。调用超时或断开时，操作可能已经执行。'],
  expiresAt: null, irreversible: false, approveLabel: '确认只读，授权', denyLabel: '取消', status: 'pending',
});
