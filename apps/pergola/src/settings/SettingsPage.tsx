import type { Health, SettingsValue } from '@wivyn/accord';
import { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { BridgeRead } from '@/lib/use-bridge-read';
import { bridge } from '@/lib/bridge';
import { AboutSection } from './AboutSection';

type Props = { health: BridgeRead<Health>; writable: boolean };

export function SettingsPage({ health, writable }: Props) {
  const [tab, setTab] = useState('model');
  const [value, setValue] = useState<SettingsValue>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState('openai-compatible');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [modelId, setModelId] = useState('');
  const [modelIds, setModelIds] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [instructions, setInstructions] = useState<{ name: string; text: string }>();
  async function reload() {
    try {
      const next = await bridge().settings.get(); setValue(next); setError('');
      if (next.model) { setProvider(next.model.provider); setBaseUrl(next.model.baseUrl); setModelId(next.model.modelId); setModelIds((next.model.modelIds ?? []).join(', ')); }
    } catch { setError('设置读取失败，请重试。'); }
  }
  useEffect(() => { void reload(); }, []);
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try {
      setValue(await bridge().settings.model({ provider, baseUrl, modelId, modelIds: modelIds.split(/[,，\n]/).map(id => id.trim()).filter(Boolean), ...(apiKey ? { apiKey } : {}) }));
      setApiKey(''); setNotice('模型配置已保存并立即应用。');
    } catch { setError('模型配置保存失败，请检查地址、模型与 API Key。'); }
    finally { setBusy(false); }
  }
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
          {notice && <p role="status" className="text-muted-foreground">{notice}</p>}
          {!value && <Button variant="outline" onClick={() => void reload()}>重新读取</Button>}
          <TabsContent value="model">
            <form onSubmit={event => void save(event)} className="max-w-lg space-y-4">
              <p className="text-sm text-muted-foreground">配置 OpenAI 兼容服务。保存后新建对话使用默认模型。已有对话保留仍在列表中的模型。</p>
              <label className="block space-y-2 text-sm">Provider<Input value={provider} onChange={event => setProvider(event.target.value)} required maxLength={100} /></label>
              <label className="block space-y-2 text-sm">Base URL<Input type="url" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} required /></label>
              <label className="block space-y-2 text-sm">模型 ID<Input value={modelId} onChange={event => setModelId(event.target.value)} required maxLength={200} /></label>
              <label className="block space-y-2 text-sm">其他模型 ID<Input value={modelIds} onChange={event => setModelIds(event.target.value)} placeholder="同一服务的模型，用逗号分隔" maxLength={12_800} /></label>
              <label className="block space-y-2 text-sm">API Key<Input type="password" autoComplete="new-password" value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder={value?.model?.configured ? '已保存，留空保留现有 Key' : '输入 API Key'} required={!value?.model?.configured} maxLength={4096} /></label>
              <p className="text-xs text-muted-foreground">API Key 仅写入 Heartwood，不会读回到界面。</p>
              <Button disabled={!writable || busy} type="submit">{busy ? '保存中…' : '保存模型'}</Button>
            </form>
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
