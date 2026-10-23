import type { DesktopPlatform, ResidentSettings } from '@wivyn/contracts';
import { Bell, PanelTop } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { bridge } from '@/lib/bridge';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { notificationState, residentState } from './describe';
import { Dot, toneText } from './parts';
import { SettingRow } from './SettingRow';
import { Loading } from './SkillsSection';
import { report, useLane } from './use-settings';

type Background = { settings: ResidentSettings; platform: DesktopPlatform };
type Props = { read: BridgeRead<Background>; reload: () => void; writable: boolean };

/** Tray and notifications. The switch is the owner's choice; the line under it is what the system actually did. */
export function BackgroundSection({ read, reload, writable }: Props) {
  // Setting the same value twice is harmless, but a lost reply still only re-reads.
  const [lane, busy] = useLane(reload);
  if (read.status !== 'ready') return <Loading read={read} label="后台运行" />;
  const { settings, platform } = read.value;
  const save = async (change: Partial<ResidentSettings>) => {
    const outcome = await lane.run(() => bridge().proactive.setResident({ ...settings, ...change }));
    // The platform's answer arrives on the next read, so read now rather than show the setting alone.
    if (outcome.status === 'saved') reload();
    report(outcome);
  };
  const resident = residentState[platform.resident];
  const notification = notificationState[platform.notification];

  return (
    <ul className="flex flex-col gap-0.5 pt-4">
      <SettingRow icon={PanelTop} title="常驻托盘" line={<><Dot tone={resident.tone} /><span className={resident.tone === 'risk' ? toneText.risk : undefined}>{resident.label}</span></>}
        control={<Switch checked={settings.enabled} disabled={!writable || busy} aria-label="常驻托盘" onCheckedChange={enabled => void save({ enabled })} />} />
      <SettingRow icon={Bell} title="任务通知" line={<><Dot tone={notification.tone} /><span className={notification.tone === 'risk' ? toneText.risk : undefined}>{notification.label}</span></>}
        control={<Switch checked={settings.notifications} disabled={!writable || busy} aria-label="任务通知" onCheckedChange={notifications => void save({ notifications })} />} />
      <p className="px-3 pt-2 pl-10 text-xs text-subtle-foreground">通知只说「有任务更新」，不含内容。能否送达由系统决定。</p>
    </ul>
  );
}
