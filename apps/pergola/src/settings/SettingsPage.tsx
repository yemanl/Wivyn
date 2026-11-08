import { useSettingsSections } from '@/vines/registry';

/**
 * Settings: one section per registered Vine part. Every section stays mounted while another shows, so a draft survives
 * switching; `active` tells each one that the page is open.
 */
export function SettingsPage({ section, active = true }: { section: string; active?: boolean }) {
  const settingsSections = useSettingsSections();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center px-6"><h1 className="text-sm font-medium">设置</h1></header>
      <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[768px] px-6 pb-10 pt-12">
          {settingsSections.map(({ id, Section }) => <div key={id} hidden={id !== section}><Section active={active} selected={id === section} /></div>)}
        </div>
      </div>
    </div>
  );
}
