import type { Health, SettingsValue } from '@wivyn/accord';
import { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { ModelSection } from './ModelSection';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { bridge } from '@/lib/bridge';
import { AboutSection } from './AboutSection';

type Props = { health: BridgeRead<Health>; writable: boolean };

export function SettingsPage({ health, writable }: Props) {
  const [tab, setTab] = useState('model');
  const [value, setValue] = useState<SettingsValue>();
  const [error, setError] = useState('');
  const [instructions, setInstructions] = useState<{ name: string; text: string }>();
  async function reload() {
    try {
      const next = await bridge().settings.get(); setValue(next); setError('');

    } catch { setError('设置读取失败，请重试。'); }
  }
  useEffect(() => { void reload(); }, []);
  async function readSkill(name: string) {
    try { const skill = await bridge().settings.skill(name); setInstructions({ name, text: skill.instructions ?? '' }); setError(''); }
    catch { setError('Skill 读取失败，文件可能已修改，请刷新。'); }
  }
  return (
    <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
      <header className="flex h-11 shrink-0 items-center gap-4 px-5">
        <h1 className="text-sm font-medium">设置</h1>
        <TabsList variant="line">
          <TabsTrigger value="model">模型</TabsTrigger>
          <TabsTrigger value="vines">Vines</TabsTrigger>
          <TabsTrigger value="graft">Graft</TabsTrigger>
          <TabsTrigger value="about">关于</TabsTrigger>
        </TabsList>
      </header>
      <div data-scroller className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 px-5 pb-10 pt-5">
          {error && <p role="alert" className="text-destructive">{error}</p>}

          {!value && <Button variant="outline" onClick={() => void reload()}>重新读取</Button>}
          <TabsContent value="model">
            {value && <ModelSection value={value} writable={writable} onSaved={setValue} />}
          </TabsContent>
          <TabsContent value="vines" className="space-y-4">
            <p className="text-sm text-muted-foreground">Vines 扩展位于 ~/.wivyn/extensions，修改后自动加载。Web 使用 web.json 中的 API Key。MCP 从 mcp.json 自动连接。</p>
            <Button variant="outline" onClick={() => void reload()}>刷新 Vines</Button>
            {value?.vines.map((vine, index) => <div key={`${vine.name}-${index}`} className="border-b py-3"><div className="flex justify-between text-sm"><span>{vine.name}</span><span className="text-muted-foreground">{{ loaded: '已加载', connected: '已连接', failed: '失败', unconfigured: '未配置' }[vine.status]}</span></div><p className="text-sm text-muted-foreground">{vine.description}</p>{vine.error && <p className="text-sm text-destructive">{vine.error}</p>}</div>)}
            {value?.vines.length === 0 && <p className="text-sm text-muted-foreground">尚无 Vines。可以请 Agent 创建扩展。</p>}
          </TabsContent>
          <TabsContent value="graft" className="space-y-4">
            <p className="text-sm text-muted-foreground">Skills 位于 ~/.wivyn/skills/*/SKILL.md，默认可用。Agent 按需读取说明，也可以创建和修改文件。</p>
            <Button variant="outline" onClick={() => void reload()}>刷新 Skills</Button>
            {value?.skills.map(skill => <div key={skill.path} className="border-b py-3"><Button variant="ghost" onClick={() => void readSkill(skill.name)}>{skill.name}</Button><p className="text-sm text-muted-foreground">{skill.description}</p><p className="break-all text-xs text-muted-foreground">{skill.path}</p>{instructions?.name === skill.name && <pre className="mt-3 whitespace-pre-wrap rounded-md bg-muted p-4 text-sm">{instructions.text}</pre>}</div>)}
            {value?.skills.length === 0 && <p className="text-sm text-muted-foreground">尚无 Skills。可以请 Agent 记录一个可复用的工作流程。</p>}
          </TabsContent>
          <TabsContent value="about"><AboutSection health={health} /></TabsContent>
        </div>
      </div>
    </Tabs>
  );
}
