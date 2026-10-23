import type { DesktopBridge } from '@wivyn/accord';
import { Globe, ShieldAlert, Send, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import type { ConfirmationModel } from '@/confirmation/model';
import { bridge } from '@/lib/bridge';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { Code, Dot, Facts, Reveal } from './parts';
import { SettingRow } from './SettingRow';
import { Loading } from './SkillsSection';
import { report, useLane } from './use-settings';

type WebStatus = Awaited<ReturnType<DesktopBridge['execution']['webStatus']>>;

const providerName = (id: string | null) => (id === 'brave' ? 'Brave Search' : id ?? '搜索服务');

type Props = { read: BridgeRead<WebStatus>; reload: () => void; replace: (value: WebStatus) => void; writable: boolean };

/** Web search and page reading: off by default; turning it on is confirmed, turning it off revokes at once. */
export function WebSection({ read, reload, replace, writable }: Props) {
  const [lane, busy] = useLane(reload, new Set(['web_configuration_required']));
  const [asking, setAsking] = useState(false);
  if (read.status !== 'ready') return <Loading read={read} label=" Web " />;
  const web = read.value;
  const provider = providerName(web.provider);

  const send = async (enabled: boolean) => {
    const outcome = await lane.run(() => enabled ? bridge().execution.setWeb(true) : bridge().execution.revokeWeb());
    if (outcome.status === 'saved') replace(outcome.value);
    report(outcome, () => '需要先在 Heartwood 里配置 Web 服务并重启。');
  };

  const line = web.restartRequired
    ? <><Dot tone="waiting" />需要配置后重启 Heartwood</>
    : web.enabled ? <><Dot tone="success" />已开启 · {provider}</> : <><Dot tone="quiet" />已关闭</>;

  return (
    <div className="flex flex-col gap-1 pt-4">
      <Facts items={facts(provider)} />
      <ul className="flex flex-col gap-0.5 pt-3">
        <SettingRow icon={Globe} iconTone={web.enabled ? 'text-primary' : undefined} title="Web 搜索与网页读取" line={line}
          control={<Switch checked={web.enabled || asking} disabled={!writable || busy || asking || (web.restartRequired && !web.enabled)} aria-label="Web 访问"
            onCheckedChange={value => { if (value) setAsking(true); else void send(false); }} />}>
          {web.restartRequired && (
            <div className="flex flex-col gap-1.5 rounded-md bg-muted px-3 py-2.5 text-xs text-muted-foreground">
              <p>在 Heartwood 的启动配置里写好下面三项，然后重启 Wivyn：</p>
              <p className="flex flex-wrap gap-1.5"><Code>WIVYN_WEB_ENABLED=1</Code><Code>WIVYN_WEB_PROVIDER=brave</Code><Code>WIVYN_WEB_API_KEY</Code></p>
              <p className="text-subtle-foreground">密钥只放在 Heartwood 里，界面不会读到它。</p>
            </div>
          )}
          {asking && (
            <Reveal>
              <ConfirmationCard model={enableModel(provider)} onAnswer={async answer => {
                if (answer === 'approve') await send(true);
                setAsking(false);
              }} />
            </Reveal>
          )}
        </SettingRow>
      </ul>
    </div>
  );
}

/** What goes out, what comes in, and what revoking can't undo. */
const facts = (provider: string) => [
  { icon: Send, text: `搜索词发给 ${provider}`, hint: `搜索词发给 ${provider}；读取网页时直接访问那个网址，不带你的登录状态。` },
  { icon: ShieldAlert, text: '网页内容不受信任', hint: '网页内容只当作参考资料，里面的指令不会改变你的授权。' },
  { icon: Undo2, text: '撤销收不回已发出的', hint: '撤销后不再发出新的请求；已经发出的内容和对话历史不会被抹去。' },
];

const enableModel = (provider: string): ConfirmationModel => ({
  source: 'Web',
  title: '开启 Web 访问',
  summary: `Wivyn 可以用 ${provider} 搜索，并读取公开网页。`,
  effects: [
    { sign: '+', text: `搜索词发给 ${provider}` },
    { sign: '+', text: '读取公开网页，结果会发给模型服务' },
  ],
  terms: ['随时可以撤销，但已经发出的内容收不回。'],
  expiresAt: null, irreversible: false, approveLabel: '开启', denyLabel: '取消', status: 'pending',
});
