import { useEffect, useState } from 'react';
import type { ModelSettings as Settings } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/app-shell/workspace';
import { vines } from '@/lib/bridge';
import type { SettingsSectionProps } from '../types';
import { ModelSection } from './ModelSection';

/** 模型: reads the saved configuration each time Settings opens; the draft survives switching sections. */
export function ModelSettings({ active, selected }: SettingsSectionProps) {
  const { writable } = useWorkspace();
  const [value, setValue] = useState<Settings>();
  const [failed, setFailed] = useState(false);
  async function load() {
    try { setValue(await vines.models.settings({})); setFailed(false); } catch { setFailed(true); }
  }
  useEffect(() => { if (active) void load(); }, [active]);
  return (
    <section aria-label="模型配置">
      <h2 className="mb-6 text-xl font-medium">模型配置</h2>
      {failed && <p role="alert" className="text-destructive">模型配置读取失败，请重试。</p>}
      {!value && <Button variant="outline" onClick={() => void load()}>重新读取</Button>}
      {value && <ModelSection value={value} writable={writable} onSaved={setValue} active={active && selected} />}
    </section>
  );
}
