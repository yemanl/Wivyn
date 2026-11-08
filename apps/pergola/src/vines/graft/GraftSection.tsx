import { useEffect, useState } from 'react';
import type { FileSkill } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import type { SettingsSectionProps } from '../types';
import { graftClient } from './client';

/** Who wrote a Skill: the owner, unless a Vine drafted it. */
function originLabel(origin: string | undefined) {
  if (!origin) return '你写的';
  return origin === 'vesper' ? 'Vesper 起草' : `${origin} 起草`;
}

/** Graft: the file Skills in `~/.wivyn/skills`, each readable in place, with who wrote it. */
export function GraftSection({ active }: SettingsSectionProps) {
  const [skills, setSkills] = useState<FileSkill[]>();
  const [error, setError] = useState('');
  const [instructions, setInstructions] = useState<{ name: string; text: string }>();
  async function load() {
    try { setSkills(await graftClient.list({})); setError(''); } catch { setError('Skills 读取失败，请重试。'); }
  }
  useEffect(() => { if (active) void load(); }, [active]);
  async function read(name: string) {
    try { const skill = await graftClient.read({ name }); setInstructions({ name, text: skill.instructions ?? '' }); setError(''); }
    catch { setError('Skill 读取失败，文件可能已修改，请刷新。'); }
  }
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-medium">Graft</h2>
      <p className="text-sm text-muted-foreground">Skills 位于 ~/.wivyn/skills/*/SKILL.md，默认可用。Agent 按需读取说明，也可以创建和修改文件。Vesper 会把做过两次以上的流程起草成 Skill；删掉的不会再起草。</p>
      <Button variant="outline" onClick={() => void load()}>刷新 Skills</Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {skills?.map(skill => (
        <div key={skill.path} className="border-b py-3">
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => void read(skill.name)}>{skill.name}</Button>
            <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{originLabel(skill.origin)}</span>
          </div>
          <p className="text-sm text-muted-foreground">{skill.description}</p>
          <p className="break-all text-xs text-muted-foreground">{skill.path}</p>
          {instructions?.name === skill.name && <pre className="mt-3 whitespace-pre-wrap rounded-md bg-muted p-4 text-sm">{instructions.text}</pre>}
        </div>
      ))}
      {skills?.length === 0 && <p className="text-sm text-muted-foreground">尚无 Skills。可以请 Agent 记录一个可复用的工作流程。</p>}
    </div>
  );
}
