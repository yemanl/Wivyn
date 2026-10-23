import type { SkillDiscovery, SkillMetadata } from '@wivyn/accord';
import { EyeOff, LockKeyhole, RotateCw, ScrollText, Send } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { bridge } from '@/lib/bridge';
import { useBridgeRead, type BridgeRead } from '@/lib/use-bridge-read';
import { Inspector } from '@/inspector/Inspector';
import { RowGroup, WorkRow } from '@/work-row/WorkRow';
import { charCount, skillError } from './describe';
import { Code, Details, Facts, Fingerprint, Note } from './parts';
import { useSettingsView } from './settings-store';
import { report, useLane } from './use-settings';

const facts = [
  { icon: EyeOff, text: '默认关闭', hint: '新发现的 Skill 和文件变过的 Skill 都从关闭开始，只有你能打开。' },
  { icon: LockKeyhole, text: '不授予权限', hint: '说明只是文字：不会因此获得工具、网络、命令或写入权限，附带的脚本和资源不会自动运行。' },
  { icon: Send, text: '启用后会发给模型服务', hint: 'Agent 用到的说明会随对话发给你配置的模型服务。关闭后，已经发出的内容和对话历史不会被抹去。' },
];

type Props = {
  read: BridgeRead<SkillDiscovery>;
  reload: () => void;
  replace: (value: SkillDiscovery) => void;
  writable: boolean;
};

/** Local Skills: off by default, one switch each, and their instructions on request. */
export function SkillsSection({ read, reload, replace, writable }: Props) {
  const { open, toggle, replaced, setReplaced } = useSettingsView();
  const [lane, busy] = useLane(reload);
  // The value the owner just asked for, shown until the Engine's answer replaces it.
  const [asked, setAsked] = useState<{ id: string; enabled: boolean } | null>(null);

  const set = async (skill: SkillMetadata, enabled: boolean) => {
    setAsked({ id: skill.id, enabled });
    const outcome = await lane.run(() => bridge().capabilities.setSkill(skill.id, enabled));
    setAsked(null);
    if (outcome.status === 'saved') {
      replace(outcome.value);
      if (enabled && replaced.has(skill.name)) setReplaced(new Set([...replaced].filter(name => name !== skill.name)));
    }
    report(outcome);
  };

  if (read.status !== 'ready') return <Loading read={read} label="Skill" />;
  const { skills, errors, truncated } = read.value;

  return (
    <div className="flex flex-col gap-1 pt-4">
      <Facts items={facts} />
      {skills.length === 0 ? (
        <p className="py-16 text-center text-sm text-subtle-foreground">
          没有找到 Skill。在 Heartwood 启动配置里设置 <Code>WIVYN_SKILLS_DIRECTORY</Code>。
        </p>
      ) : (
        <RowGroup label="本地 Skill" count={skills.length}>
          {skills.map(skill => {
            const key = `skill/${skill.id}`;
            const checked = asked?.id === skill.id ? asked.enabled : skill.enabled;
            const changed = replaced.has(skill.name) && !skill.enabled;
            const isOpen = open.has(key);
            return (
              <WorkRow
                key={skill.id}
                icon={ScrollText}
                iconTone={skill.enabled ? 'text-primary' : undefined}
                title={skill.name}
                // Open, the full description is below; the line then says only where things stand.
                line={changed ? <span className="text-waiting">文件变了，已自动关闭，确认后再打开</span> : isOpen ? (skill.enabled ? '已启用' : '未启用') : skill.description}
                open={isOpen}
                onOpenChange={value => toggle(key, value)}
                control={<Switch checked={checked} disabled={!writable || busy} aria-label={`启用 ${skill.name}`} onCheckedChange={value => void set(skill, value)} />}
              >
                <SkillDetail skill={skill} />
              </WorkRow>
            );
          })}
        </RowGroup>
      )}
      {errors.length > 0 && (
        <Note tone="waiting">另有 {errors.length} 个没有载入：{[...new Set(errors.map(e => skillError[e.code]))].join('、')}</Note>
      )}
      {truncated && <Note>只显示前 {skills.length} 个。</Note>}
    </div>
  );
}

function SkillDetail({ skill }: { skill: SkillMetadata }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground break-words whitespace-pre-wrap select-text">{skill.description}</p>
      <Details rows={[['路径', <Code>{skill.path}</Code>], ['指纹', <Fingerprint value={skill.id} />]]} />
      {skill.enabled ? <Instructions skill={skill} /> : <p className="text-xs text-subtle-foreground">打开后可以查看说明全文。</p>}
    </div>
  );
}

/** Read once when the row opens, and again only when asked; the list's refreshes never re-read the body. */
function Instructions({ skill }: { skill: SkillMetadata }) {
  const [read, reload] = useBridgeRead(async wivyn => {
    const value = await wivyn.capabilities.readSkill(skill.id);
    // The body must belong to the exact Skill shown, still enabled.
    if (value.skill.id !== skill.id || !value.skill.enabled) throw new Error('skill_unavailable');
    return value.instructions;
  }, { deps: [skill.id] });

  const refresh = (
    <Button variant="ghost" size="icon-xs" aria-label="重新读取说明" disabled={read.status === 'loading'} onClick={reload}>
      <RotateCw />
    </Button>
  );
  if (read.status === 'loading') return <Skeleton className="h-24 w-full" aria-label="正在读取说明" />;
  if (read.status === 'failed') {
    return <p className="flex items-center gap-1 text-xs text-destructive" role="status">没能读到说明，这不代表文件不存在。{refresh}</p>;
  }
  return <Inspector label="SKILL.md" meta={`不受信任 · ${charCount(read.value)}`} text={read.value} tools={refresh} />;
}

/** The first read of a section: skeleton rows, or why there is nothing yet. */
export function Loading({ read, label }: { read: BridgeRead<unknown>; label: string }) {
  if (read.status === 'failed') return <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时读不到{label}设置，正在重试。</p>;
  return (
    <div className="flex flex-col gap-3 px-3 pt-8" role="status" aria-label={`正在读取${label}`}>
      {[0, 1, 2].map(i => <div key={i} className="flex flex-col gap-1.5"><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-72" /></div>)}
    </div>
  );
}
