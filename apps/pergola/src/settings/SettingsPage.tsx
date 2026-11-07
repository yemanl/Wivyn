import type { AgentReadiness, FileSkill, McpServer, ModelSettings, VineStatus } from '@wivyn/accord';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { SettingsSection } from '@/app-shell/shell-store';
import { Button } from '@/components/ui/button';
import { ModelSection } from './ModelSection';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { vines } from '@/lib/bridge';
import { AboutSection } from './AboutSection';
import { AppearanceSection } from './AppearanceSection';

type Props = { readiness: BridgeRead<AgentReadiness>; writable: boolean; section: SettingsSection; active?: boolean; archive?: ReactNode };

export function SettingsPage({ readiness, writable, section, active = true, archive }: Props) {
  const [model, setModel] = useState<ModelSettings>();
  const [skills, setSkills] = useState<FileSkill[]>([]);
  const [extensions, setExtensions] = useState<(VineStatus | McpServer)[]>([]);
  const [error, setError] = useState('');
  const [instructions, setInstructions] = useState<{ name: string; text: string }>();
  async function reload() {
    try {
      const [nextModel, nextSkills, servers, loaded] = await Promise.all([vines.models.settings({}), vines.graft.list({}), vines.mcp.list({}), vines.trellis.vines({})]);
      // The built-in Vines are Wivyn itself; this list shows what the owner added.
      setModel(nextModel); setSkills(nextSkills); setExtensions([...servers, ...loaded.filter(vine => vine.source === 'user')]); setError('');
    } catch { setError('设置读取失败，请重试。'); }
  }
  useEffect(() => { if (active) void reload(); }, [active]);
  async function readSkill(name: string) {
    try { const skill = await vines.graft.read({ name }); setInstructions({ name, text: skill.instructions ?? '' }); setError(''); }
    catch { setError('Skill 读取失败，文件可能已修改，请刷新。'); }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-11 shrink-0 items-center px-6"><h1 className="text-sm font-medium">设置</h1></header>
      <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[768px] space-y-4 px-6 pb-10 pt-12">
          {error && <p role="alert" className="text-destructive">{error}</p>}

          {!model && <Button variant="outline" onClick={() => void reload()}>重新读取</Button>}
          <section hidden={section !== 'model'} aria-label="模型配置">
            <h2 className="mb-6 text-xl font-medium">模型配置</h2>
            {model && <ModelSection value={model} writable={writable} onSaved={setModel} active={active && section === 'model'} />}
          </section>
          <section hidden={section !== 'appearance'}><AppearanceSection active={active && section === 'appearance'} /></section>
          <section hidden={section !== 'vines'} className="space-y-4"><h2 className="text-xl font-medium">Vines</h2>
            <p className="text-sm text-muted-foreground">Vines 扩展位于 ~/.wivyn/extensions，修改后自动加载。默认预置 Web（web_fetch 开箱即用，web_search 按需读取 ~/.wivyn/web.json）与 Pele。MCP 从 mcp.json 自动连接。</p>
            <Button variant="outline" onClick={() => void reload()}>刷新 Vines</Button>
            {extensions.map((vine, index) => <div key={`${vine.name}-${index}`} className="border-b py-3"><div className="flex justify-between text-sm"><span>{vine.name}</span><span className="text-muted-foreground">{{ loaded: '已加载', connected: '已连接', failed: '失败' }[vine.status]}</span></div><p className="text-sm text-muted-foreground">{vine.description}</p>{vine.error && <p className="text-sm text-destructive">{vine.error}</p>}</div>)}
            {model && extensions.length === 0 && <p className="text-sm text-muted-foreground">尚无 Vines。可以请 Agent 创建扩展。</p>}
          </section>
          <section hidden={section !== 'graft'} className="space-y-4"><h2 className="text-xl font-medium">Graft</h2>
            <p className="text-sm text-muted-foreground">Skills 位于 ~/.wivyn/skills/*/SKILL.md，默认可用。Agent 按需读取说明，也可以创建和修改文件。</p>
            <Button variant="outline" onClick={() => void reload()}>刷新 Skills</Button>
            {skills.map(skill => <div key={skill.path} className="border-b py-3"><Button variant="ghost" onClick={() => void readSkill(skill.name)}>{skill.name}</Button><p className="text-sm text-muted-foreground">{skill.description}</p><p className="break-all text-xs text-muted-foreground">{skill.path}</p>{instructions?.name === skill.name && <pre className="mt-3 whitespace-pre-wrap rounded-md bg-muted p-4 text-sm">{instructions.text}</pre>}</div>)}
            {model && skills.length === 0 && <p className="text-sm text-muted-foreground">尚无 Skills。可以请 Agent 记录一个可复用的工作流程。</p>}
          </section>
          <section hidden={section !== 'archive'}>{archive}</section>
          <section hidden={section !== 'about'}><AboutSection readiness={readiness} /></section>
        </div>
      </div>
    </div>
  );
}
