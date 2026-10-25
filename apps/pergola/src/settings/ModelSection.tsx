import { useEffect, useRef, useState } from 'react';
import { ModelInputSchema, ModelProbeInputSchema, type SettingsValue } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { bridge } from '@/lib/bridge';
import { createDraftIdentity, sameModelEndpoint } from './model-draft';

const errors: Record<string, string> = { auth: '认证失败，请检查 API Key。', model: '模型不可用，请检查模型 ID。', url: '服务地址无效，请使用 HTTPS 或本机 HTTP 地址。', network: '连接失败，请检查网络与服务地址后重试。', timeout: '连接超时，请重试。', unsupported: '服务不支持模型发现，请手动填写模型 ID。', invalid_response: '服务返回了无效响应，请检查 Chat Completions 兼容性。', key_required: '服务地址已改变或尚无凭据，请输入 API Key。', runtime_unavailable: '服务暂不可用，请重试。' };
export function ModelSection({ value, writable, onSaved, active = true }: { active?: boolean; value: SettingsValue; writable: boolean; onSaved(value: SettingsValue): void }) {
  const [draft, setDraft] = useState(() => ({ provider: value.model?.provider ?? 'openai-compatible', baseUrl: value.model?.baseUrl ?? 'https://api.openai.com/v1', modelId: value.model?.modelId ?? '', modelIds: value.model?.modelIds?.join(', ') ?? '', apiKey: '' }));
  const identity = useRef(createDraftIdentity());
  const [busy, setBusy] = useState<'save' | 'discover' | 'test' | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { const current = createDraftIdentity(); identity.current = current; return () => current.dispose(); }, []);
  useEffect(() => {
    if (!active) { identity.current.invalidate(); setBusy(current => current === 'save' ? current : null); setModels([]); setMessage(''); setError(''); }
  }, [active]);
  const reusable = Boolean(value.model?.configured && sameModelEndpoint(draft.baseUrl, value.model.baseUrl));
  const input = { ...draft, modelIds: [...new Set(draft.modelIds.split(/[,，\n]/).map(id => id.trim()).filter(Boolean))], ...(draft.apiKey ? {} : { apiKey: undefined }) };
  const valid = ModelInputSchema.safeParse(input).success && Boolean(draft.apiKey || reusable);
  const discoverable = ModelProbeInputSchema.safeParse(input).success && Boolean(draft.apiKey || reusable);
  function edit(field: keyof typeof draft, text: string) {
    identity.current.invalidate(); setBusy(null); setMessage(''); setError('');
    if (field === 'baseUrl' || field === 'apiKey') setModels([]);
    setDraft(current => ({ ...current, [field]: text }));
  }
  async function run(action: 'save' | 'discover' | 'test') {
    if (!writable || (action === 'discover' ? !discoverable : !valid)) return;
    const token = identity.current.begin(); if (token === undefined) return;
    setBusy(action); setMessage(''); setError('');
    try {
      if (action === 'discover') {
        const found = await bridge().settings.discover(input);
        if (!identity.current.current(token)) return;
        setModels(found); setMessage(found.length ? `已发现 ${found.length} 个模型，可选择或手动填写。` : '服务未返回模型，请手动填写模型 ID。');
      } else if (action === 'test') {
        await bridge().settings.test(input);
        if (identity.current.current(token)) setMessage('连接成功，所选模型已返回有效回复。草稿尚未保存。');
      } else {
        const saved = await bridge().settings.model(input);
        onSaved(saved);
        setDraft(current => ({ ...current, apiKey: '' })); setBusy(null);
        if (identity.current.current(token)) setMessage('模型配置已保存并立即应用。');
      }
    } catch (failure) { if (identity.current.current(token)) setError(errors[failure instanceof Error ? failure.message : ''] ?? '操作失败，请检查地址、模型与 API Key 后重试。'); }
    finally { identity.current.finish(token); if (action === 'save' || identity.current.current(token)) setBusy(null); }
  }
  return <form onSubmit={event => { event.preventDefault(); void run('save'); }} className="space-y-4">
    <div className="space-y-1 rounded-md bg-muted p-3 text-sm" aria-label="当前生效配置">
      <p>当前生效来源：{{ file: '~/.wivyn/config.json', environment: '环境变量 / .env', none: '尚未配置' }[value.modelSource]}</p>
      {value.model && <p className="break-all text-muted-foreground">{value.model.baseUrl} · {value.model.modelId}</p>}
      <p className="text-muted-foreground">{value.model?.configured ? '当前凭据可用' : '尚无可用凭据'}</p>
    </div>
    <p className="text-sm text-muted-foreground">使用 OpenAI Chat Completions 兼容协议。发现与测试仅检查草稿；保存后立即生效，新建对话使用默认模型，已有对话保留仍在列表中的模型。</p>
    <fieldset disabled={!writable || busy === 'save'} className="space-y-4">
      <label className="block space-y-2 text-sm">服务名称<Input value={draft.provider} onChange={event => edit('provider', event.target.value)} required maxLength={100} /></label>
      <label className="block space-y-2 text-sm">Base URL<Input type="url" value={draft.baseUrl} onChange={event => edit('baseUrl', event.target.value)} required maxLength={2048} /></label>
      <label className="block space-y-2 text-sm">API Key<Input type="password" autoComplete="new-password" value={draft.apiKey} onChange={event => edit('apiKey', event.target.value)} placeholder={reusable ? '留空复用当前服务的 Key' : '请输入此服务的 API Key'} required={!reusable} maxLength={4096} /></label>
      <p className="text-xs text-muted-foreground">API Key 不会读回界面。仅同一服务地址可留空复用；更换地址需要输入新的 Key。</p>
      <Button type="button" variant="outline" disabled={!discoverable || busy !== null} onClick={() => void run('discover')}>{busy === 'discover' ? '发现中…' : '获取模型'}</Button>
      {models.length > 0 && <Select value="" onValueChange={id => edit('modelId', id)}><SelectTrigger aria-label="选择发现的模型"><SelectValue placeholder="选择默认模型" /></SelectTrigger><SelectContent>{models.map(id => <SelectItem key={id} value={id}>{id}</SelectItem>)}</SelectContent></Select>}
      <label className="block space-y-2 text-sm">模型 ID<Input value={draft.modelId} onChange={event => edit('modelId', event.target.value)} required maxLength={200} placeholder="选择模型或手动填写" /></label>
      <label className="block space-y-2 text-sm">其他模型 ID<Input value={draft.modelIds} onChange={event => edit('modelIds', event.target.value)} placeholder="同一服务的模型，用逗号分隔" maxLength={12_800} /></label>
      {models.length > 0 && <Button type="button" variant="ghost" onClick={() => edit('modelIds', models.filter(id => id !== draft.modelId).slice(0, 63).join(', '))}>将发现的模型加入其他模型</Button>}
      <div className="flex gap-2"><Button type="button" variant="outline" disabled={!valid || busy !== null} onClick={() => void run('test')}>{busy === 'test' ? '测试中…' : '测试连接'}</Button><Button disabled={!valid || busy !== null} type="submit">{busy === 'save' ? '保存中…' : '保存模型'}</Button></div>
    </fieldset>
    {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </form>;
}
