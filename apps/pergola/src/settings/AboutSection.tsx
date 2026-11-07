import type { AgentReadiness } from '@wivyn/accord';
import { Box, Cpu, Database, KeyRound, Sparkles } from 'lucide-react';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { agentReadiness } from './describe';
import { Dot } from './parts';
import { SettingRow } from './SettingRow';

/** What runs underneath and where data lives, in one line each. */
export function AboutSection({ readiness }: { readiness: BridgeRead<AgentReadiness> }) {
  const answered = readiness.status === 'ready' ? readiness.value : null;
  const agent = answered ? agentReadiness[answered] : null;
  return (
    <ul className="flex flex-col gap-0.5 pt-4">
      <SettingRow icon={Cpu} title="Heartwood"
        line={answered ? <><Dot tone="success" />已连接</> : <><Dot tone={readiness.status === 'failed' ? 'risk' : 'waiting'} />{readiness.status === 'failed' ? '未连接' : '正在连接'}</>} />
      <SettingRow icon={Box} title="Agent 运行时" line={answered ? 'Pi Durable' : '—'} />
      <SettingRow icon={Sparkles} title="模型服务"
        line={agent ? <><Dot tone={agent.tone} />{agent.label}{answered !== 'ready' && ' · 在模型标签页设置模型服务'}</> : '—'} />
      <SettingRow icon={Database} title="本地数据" line="对话、记忆和设置存在这台电脑上，只有 Heartwood 读写数据库" />
      <SettingRow icon={KeyRound} title="密钥" line="模型和 Web 服务的密钥只在 Heartwood 里，界面拿不到" />
      <p className="px-3 pt-2 pl-10 text-xs text-subtle-foreground">对话内容会发给你配置的模型服务。Wivyn 不承诺离线或加密。</p>
    </ul>
  );
}
