import { useEffect, useRef, useState } from 'react';
import { inferModelCapabilities, ModelInputSchema, ModelProbeInputSchema, type CompactionPreference, type ConfiguredModel, type ModelInput, type ModelSettings, type ProviderInput } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { vines } from '@/lib/bridge';
import { createDraftIdentity, sameModelEndpoint } from './model-draft';

const errors: Record<string, string> = {
  auth: '认证失败，请检查 API Key。',
  model: '模型不可用，请检查模型 ID。',
  url: '服务地址无效，请使用 HTTPS 或本机 HTTP 地址。',
  network: '连接失败，请检查网络与服务地址后重试。',
  timeout: '连接超时，请重试。',
  unsupported: '服务不支持模型发现，请手动填写模型 ID。',
  invalid_response: '服务返回了无效响应，请检查 Chat Completions 兼容性。',
  key_required: '服务地址已改变或尚无凭据，请输入 API Key。',
  runtime_unavailable: '服务暂不可用，请重试。',
};

const WINDOW_PRESETS = [
  { value: 32_768, label: '32K' },
  { value: 64_000, label: '64K' },
  { value: 128_000, label: '128K' },
  { value: 200_000, label: '200K' },
  { value: 256_000, label: '256K' },
  { value: 1_000_000, label: '1M' },
] as const;

const MAX_TOKENS_PRESETS = [
  { value: 4_096, label: '4K' },
  { value: 8_192, label: '8K' },
  { value: 16_384, label: '16K' },
  { value: 32_768, label: '32K' },
  { value: 64_000, label: '64K' },
] as const;

const compact = (tokens: number) => tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(1)}M` : tokens >= 1_000 ? `${+(tokens / 1_000).toFixed(1)}K` : `${tokens}`;

function previewCompaction(limit: number, compaction: CompactionPreference) {
  const reserveRatio = compaction.thresholdPercent === 85 ? 1 / 8 : (100 - compaction.thresholdPercent) / 100;
  const reserveTokens = Math.max(1_024, Math.min(32_768, Math.floor(limit * reserveRatio)));
  const backgroundTokens = Math.max(1_024, Math.min(32_768, Math.floor(limit / 8)));
  const blockingAt = limit - reserveTokens;
  const backgroundAt = blockingAt - backgroundTokens;
  return { blockingAt, backgroundAt };
}

type DraftProvider = Omit<ProviderInput, 'apiKey'> & { apiKey: string; primaryModelId: string };

function initialDraft(value: ModelSettings): { providers: DraftProvider[]; defaultModel: { provider: string; modelId: string }; compaction: CompactionPreference } {
  if (value.model && value.model.providers.length > 0) {
    return {
      providers: value.model.providers.map(p => ({
        id: p.id,
        name: p.name,
        baseUrl: p.baseUrl,
        enabled: p.enabled,
        apiKey: '',
        models: p.models.map(m => ({ ...m })),
        primaryModelId: p.id === value.model!.defaultModel.provider ? value.model!.defaultModel.modelId : (p.models[0]?.id ?? ''),
      })),
      defaultModel: { ...value.model.defaultModel },
      compaction: { ...value.model.compaction },
    };
  }
  return {
    providers: [{
      id: 'wivyn-gateway',
      name: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      enabled: true,
      apiKey: '',
      models: [],
      primaryModelId: '',
    }],
    defaultModel: { provider: 'wivyn-gateway', modelId: '' },
    compaction: { enabled: true, thresholdPercent: 85 },
  };
}

function makeModel(id: string, existing?: ConfiguredModel): ConfiguredModel {
  if (existing && existing.id === id) return existing;
  return { id, ...inferModelCapabilities(id) };
}

export function ModelSection({ value, writable, onSaved, active = true }: { active?: boolean; value: ModelSettings; writable: boolean; onSaved(value: ModelSettings): void }) {
  const [draft, setDraft] = useState(() => initialDraft(value));
  const [selectedId, setSelectedId] = useState(() => draft.providers[0]?.id ?? 'wivyn-gateway');
  const [customModelId, setCustomModelId] = useState('');
  const [search, setSearch] = useState('');
  const identity = useRef(createDraftIdentity());
  const [busy, setBusy] = useState<'save' | 'discover' | 'test' | null>(null);
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { const current = createDraftIdentity(); identity.current = current; return () => current.dispose(); }, []);
  useEffect(() => {
    if (!active) { identity.current.invalidate(); setBusy(current => current === 'save' ? current : null); setDiscovered([]); setMessage(''); setError(''); }
  }, [active]);

  const currentProvider = draft.providers.find(p => p.id === selectedId) ?? draft.providers[0]!;
  const savedProvider = value.model?.providers.find(p => p.id === currentProvider.id)
    ?? (value.model?.providers.length === 1 && draft.providers.length === 1 ? value.model.providers[0] : undefined);
  const reusable = Boolean(savedProvider?.configured && sameModelEndpoint(currentProvider.baseUrl, savedProvider.baseUrl));

  function buildInput(): ModelInput {
    const providers: ProviderInput[] = draft.providers.map(p => {
      const primary = p.primaryModelId.trim();
      const list = [...p.models];
      if (primary && !list.some(m => m.id === primary)) list.unshift(makeModel(primary));
      return {
        id: p.id,
        name: p.name.trim() || p.id,
        baseUrl: p.baseUrl.trim(),
        enabled: p.enabled,
        ...(p.apiKey ? { apiKey: p.apiKey } : {}),
        models: list,
      };
    });
    const defProv = providers.find(p => p.id === draft.defaultModel.provider && p.enabled) ?? providers.find(p => p.enabled) ?? providers[0]!
    const defDraft = draft.providers.find(p => p.id === defProv.id);
    const defModelId = defProv.models.some(m => m.id === draft.defaultModel.modelId)
      ? draft.defaultModel.modelId
      : (defDraft?.primaryModelId.trim() || defProv.models[0]?.id || '');
    return {
      providers,
      defaultModel: { provider: defProv.id, modelId: defModelId },
      compaction: draft.compaction,
    };
  }

  const built = buildInput();
  const allCredentialsReady = draft.providers.every(p => {
    if (!p.enabled) return true;
    if (p.apiKey.trim()) return true;
    const saved = value.model?.providers.find(s => s.id === p.id)
      ?? (value.model?.providers.length === 1 && draft.providers.length === 1 ? value.model.providers[0] : undefined);
    return Boolean(saved?.configured && sameModelEndpoint(p.baseUrl, saved.baseUrl));
  });
  const valid = ModelInputSchema.safeParse(built).success && allCredentialsReady;
  const probePayload = {
    provider: currentProvider.id,
    baseUrl: currentProvider.baseUrl.trim(),
    modelId: currentProvider.primaryModelId.trim() || currentProvider.models[0]?.id || '',
    ...(currentProvider.apiKey ? { apiKey: currentProvider.apiKey } : {}),
  };
  const discoverable = ModelProbeInputSchema.safeParse({ ...probePayload, modelId: '' }).success && Boolean(currentProvider.apiKey || reusable);
  const testable = ModelProbeInputSchema.safeParse(probePayload).success && Boolean(probePayload.modelId) && Boolean(currentProvider.apiKey || reusable);

  function invalidate(clearDiscovered = false) {
    identity.current.invalidate(); setBusy(null); setMessage(''); setError('');
    if (clearDiscovered) setDiscovered([]);
  }

  function updateProvider(patch: Partial<DraftProvider>, clearDiscovered = false) {
    invalidate(clearDiscovered);
    setDraft(current => {
      const providers = current.providers.map(p => {
        if (p.id !== currentProvider.id) return p;
        const next = { ...p, ...patch };
        if (patch.primaryModelId !== undefined) {
          const trimmed = patch.primaryModelId.trim();
          if (trimmed) {
            const others = p.models.filter(m => m.id !== p.primaryModelId && m.id !== trimmed);
            const existing = p.models.find(m => m.id === trimmed);
            next.models = [makeModel(trimmed, existing), ...others];
          } else {
            next.models = p.models.filter(m => m.id !== p.primaryModelId);
          }
        }
        return next;
      });
      const updated = providers.find(p => p.id === currentProvider.id)!;
      const defaultModel = current.defaultModel.provider === currentProvider.id && patch.primaryModelId !== undefined
        ? { provider: currentProvider.id, modelId: updated.primaryModelId.trim() }
        : current.defaultModel;
      return { ...current, providers, defaultModel };
    });
  }

  function toggleModel(modelId: string) {
    const id = modelId.trim();
    if (!id) return;
    invalidate();
    setDraft(current => {
      const providers = current.providers.map(p => {
        if (p.id !== currentProvider.id) return p;
        const exists = p.models.some(m => m.id === id);
        const models = exists ? p.models.filter(m => m.id !== id) : [...p.models, makeModel(id)];
        const primaryModelId = exists && p.primaryModelId === id ? (models[0]?.id ?? '') : (p.primaryModelId || models[0]?.id || '');
        return { ...p, models, primaryModelId };
      });
      const updated = providers.find(p => p.id === currentProvider.id)!;
      const defaultModel = current.defaultModel.provider === currentProvider.id && !updated.models.some(m => m.id === current.defaultModel.modelId)
        ? { provider: currentProvider.id, modelId: updated.primaryModelId }
        : current.defaultModel;
      return { ...current, providers, defaultModel };
    });
  }

  function selectDefaultModel(providerId: string, modelId: string) {
    const id = modelId.trim();
    if (!id) return;
    invalidate();
    setDraft(current => ({
      ...current,
      providers: current.providers.map(p => p.id !== providerId ? p : {
        ...p,
        primaryModelId: id,
        models: p.models.some(m => m.id === id) ? p.models : [makeModel(id), ...p.models],
      }),
      defaultModel: { provider: providerId, modelId: id },
    }));
  }

  function updateModelConfig(modelId: string, patch: Partial<ConfiguredModel>) {
    invalidate();
    setDraft(current => ({
      ...current,
      providers: current.providers.map(p => p.id !== currentProvider.id ? p : {
        ...p,
        models: p.models.map(m => m.id === modelId ? { ...m, ...patch } : m),
      }),
    }));
  }

  function addProvider() {
    if (draft.providers.length >= 16) return;
    invalidate(true);
    const index = draft.providers.length + 1;
    const id = `provider-${index}-${Date.now().toString(36).slice(-4)}`;
    const created: DraftProvider = { id, name: `服务商 ${index}`, baseUrl: 'https://api.openai.com/v1', enabled: true, apiKey: '', models: [], primaryModelId: '' };
    setDraft(current => ({ ...current, providers: [...current.providers, created] }));
    setSelectedId(id);
  }

  function removeProvider(id: string) {
    if (draft.providers.length <= 1) return;
    invalidate(true);
    setDraft(current => {
      const providers = current.providers.filter(p => p.id !== id);
      const fallback = providers.find(p => p.enabled) ?? providers[0]!
      const defaultModel = current.defaultModel.provider === id
        ? { provider: fallback.id, modelId: fallback.primaryModelId || fallback.models[0]?.id || '' }
        : current.defaultModel;
      return { ...current, providers, defaultModel };
    });
    if (selectedId === id) {
      const remaining = draft.providers.find(p => p.id !== id);
      if (remaining) setSelectedId(remaining.id);
    }
  }

  async function run(action: 'save' | 'discover' | 'test', testModelId?: string) {
    if (!writable || (action === 'discover' ? !discoverable : action === 'test' ? !testable : !valid)) return;
    const token = identity.current.begin(); if (token === undefined) return;
    setBusy(action); setMessage(''); setError('');
    try {
      if (action === 'discover') {
        const found = await vines.models.discover({ ...probePayload, modelId: '' });
        if (!identity.current.current(token)) return;
        setDiscovered(found);
        setMessage(found.length ? `已发现 ${found.length} 个模型，可选择或手动填写。` : '服务未返回模型，请手动填写模型 ID。');
      } else if (action === 'test') {
        await vines.models.test({ ...probePayload, modelId: testModelId ?? probePayload.modelId });
        if (identity.current.current(token)) setMessage('连接成功，所选模型已返回有效回复。草稿尚未保存。');
      } else {
        const saved = await vines.models.save(built);
        onSaved(saved);
        setDraft(current => ({ ...current, providers: current.providers.map(p => ({ ...p, apiKey: '' })) }));
        setBusy(null);
        if (identity.current.current(token)) setMessage('模型配置已保存并立即应用。');
      }
    } catch (failure) {
      if (identity.current.current(token)) setError(errors[failure instanceof Error ? failure.message : ''] ?? '操作失败，请检查地址、模型与 API Key 后重试。');
    } finally {
      identity.current.finish(token);
      if (action === 'save' || identity.current.current(token)) setBusy(null);
    }
  }

  const effectiveDefaultProvider = value.model?.providers.find(p => p.id === value.model?.defaultModel.provider);
  const draftDefaultModel = built.providers.find(p => p.id === built.defaultModel.provider)?.models.find(m => m.id === built.defaultModel.modelId);
  const previewWindow = draftDefaultModel?.contextWindow ?? 128_000;
  const compactionPreview = previewCompaction(previewWindow, draft.compaction);
  const filteredDiscovered = discovered.filter(id => !search.trim() || id.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <form onSubmit={event => { event.preventDefault(); void run('save'); }} className="space-y-6">
      <div className="space-y-1 rounded-md bg-muted p-3 text-sm" aria-label="当前生效配置">
        <p>当前生效来源：{{ file: '~/.wivyn/config.json', environment: '环境变量 / .env', none: '尚未配置' }[value.modelSource]}</p>
        {value.model && effectiveDefaultProvider && (
          <p className="break-all text-muted-foreground">{effectiveDefaultProvider.baseUrl} · {value.model.defaultModel.modelId}</p>
        )}
        <p className="text-muted-foreground">{value.model?.configured ? '当前凭据可用' : '尚无可用凭据'}</p>
      </div>
      <p className="text-sm text-muted-foreground">支持管理多个 OpenAI Chat Completions 兼容服务商，并为每个模型配置独立的上下文窗口与自动压缩策略。</p>

      <fieldset disabled={!writable || busy === 'save'} className="space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">模型服务商</span>
            <Button type="button" size="xs" variant="outline" onClick={addProvider} disabled={draft.providers.length >= 16}>添加服务商</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {draft.providers.map(provider => {
              const activeCard = provider.id === currentProvider.id;
              const isDefaultProv = built.defaultModel.provider === provider.id;
              return (
                <div key={provider.id} className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${activeCard ? 'border-primary bg-tint' : 'border-border bg-card'}`}>
                  <button type="button" className="text-left font-medium" onClick={() => { setSelectedId(provider.id); setDiscovered([]); setMessage(''); setError(''); }}>
                    {provider.name || provider.id}
                  </button>
                  <span className="text-xs text-muted-foreground">{provider.models.length} 个模型</span>
                  {isDefaultProv && <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-secondary-foreground">默认</span>}
                  {draft.providers.length > 1 && (
                    <button type="button" aria-label={`删除 ${provider.name || provider.id}`} className="text-xs text-muted-foreground hover:text-destructive" onClick={() => removeProvider(provider.id)}>删除</button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-4 rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">服务商配置</span>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              启用此服务商
              <Switch checked={currentProvider.enabled} onCheckedChange={checked => updateProvider({ enabled: checked })} aria-label="启用此服务商" />
            </label>
          </div>
          <label className="block space-y-2 text-sm">服务名称<Input value={currentProvider.name} onChange={event => updateProvider({ name: event.target.value })} required maxLength={100} /></label>
          <label className="block space-y-2 text-sm">Base URL<Input type="url" value={currentProvider.baseUrl} onChange={event => updateProvider({ baseUrl: event.target.value }, true)} required maxLength={2048} /></label>
          <label className="block space-y-2 text-sm">API Key<Input type="password" autoComplete="new-password" value={currentProvider.apiKey} onChange={event => updateProvider({ apiKey: event.target.value }, true)} placeholder={reusable ? '留空复用当前服务的 Key' : '请输入此服务的 API Key'} required={!reusable && currentProvider.enabled} maxLength={4096} /></label>
          <p className="text-xs text-muted-foreground">API Key 不会读回界面。仅同一服务商且地址未变时可留空复用；更换地址需要输入新的 Key。</p>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={!discoverable || busy !== null} onClick={() => void run('discover')}>{busy === 'discover' ? '发现中…' : '获取模型'}</Button>
            {discovered.length > 0 && (
              <Button type="button" variant="ghost" onClick={() => {
                invalidate();
                setDraft(current => ({
                  ...current,
                  providers: current.providers.map(p => {
                    if (p.id !== currentProvider.id) return p;
                    const existingIds = new Set(p.models.map(m => m.id));
                    const added = discovered.filter(id => !existingIds.has(id)).slice(0, 64 - p.models.length).map(id => makeModel(id));
                    const models = [...p.models, ...added];
                    return { ...p, models, primaryModelId: p.primaryModelId || models[0]?.id || '' };
                  }),
                }));
              }}>将发现的模型全部启用</Button>
            )}
          </div>

          {discovered.length > 0 && (
            <div className="space-y-2 rounded-md bg-muted/60 p-3">
              <Select value="" onValueChange={id => selectDefaultModel(currentProvider.id, id)}>
                <SelectTrigger aria-label="选择发现的模型"><SelectValue placeholder="选择默认模型" /></SelectTrigger>
                <SelectContent>{discovered.map(id => <SelectItem key={id} value={id}>{id}</SelectItem>)}</SelectContent>
              </Select>
              {discovered.length > 6 && (
                <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索发现的模型…" aria-label="搜索发现的模型" />
              )}
              <div className="max-h-40 space-y-1 overflow-y-auto pt-1">
                {filteredDiscovered.map(id => {
                  const checked = currentProvider.models.some(m => m.id === id);
                  return (
                    <div key={id} className="flex items-center justify-between rounded px-2 py-1 text-xs hover:bg-muted">
                      <label className="flex items-center gap-2 font-mono">
                        <Checkbox checked={checked} onCheckedChange={() => toggleModel(id)} aria-label={`启用模型 ${id}`} />
                        <span>{id}</span>
                      </label>
                      <Button type="button" size="xs" variant="ghost" onClick={() => selectDefaultModel(currentProvider.id, id)}>设为默认</Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <label className="block space-y-2 text-sm">
            模型 ID
            <Input value={currentProvider.primaryModelId} onChange={event => updateProvider({ primaryModelId: event.target.value })} required={currentProvider.enabled && currentProvider.models.length === 0} maxLength={200} placeholder="选择模型或手动填写默认模型 ID" />
          </label>

          <div className="flex gap-2">
            <Input value={customModelId} onChange={event => setCustomModelId(event.target.value)} placeholder="添加其他模型 ID（回车或点击添加）" aria-label="添加其他模型 ID" maxLength={200} onKeyDown={event => {
              if (event.key === 'Enter' && customModelId.trim()) { event.preventDefault(); toggleModel(customModelId.trim()); setCustomModelId(''); }
            }} />
            <Button type="button" variant="outline" disabled={!customModelId.trim()} onClick={() => { toggleModel(customModelId.trim()); setCustomModelId(''); }}>添加模型</Button>
          </div>

          {currentProvider.models.length > 0 && (
            <div className="space-y-2 pt-2">
              <span className="text-xs font-medium text-muted-foreground">已启用模型与窗口参数（{currentProvider.models.length}）</span>
              <div className="space-y-2">
                {currentProvider.models.map(model => {
                  const isDefault = built.defaultModel.provider === currentProvider.id && built.defaultModel.modelId === model.id;
                  return (
                    <div key={model.id} className="space-y-2 rounded-md border border-border bg-background p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-medium text-sm">{model.id}</span>
                          {isDefault ? (
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">默认模型</span>
                          ) : (
                            <Button type="button" size="xs" variant="ghost" onClick={() => selectDefaultModel(currentProvider.id, model.id)}>设为默认</Button>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <Button type="button" size="xs" variant="ghost" disabled={busy !== null || (!currentProvider.apiKey && !reusable)} onClick={() => void run('test', model.id)}>测试</Button>
                          {currentProvider.models.length > 1 && (
                            <Button type="button" size="xs" variant="ghost" onClick={() => toggleModel(model.id)}>移除</Button>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <div className="flex items-center gap-1" role="group" aria-label={`${model.id} 上下文窗口`}>
                          <span className="text-muted-foreground">上下文窗口</span>
                          {WINDOW_PRESETS.map(preset => (
                            <Button
                              key={preset.value}
                              type="button"
                              size="xs"
                              variant={model.contextWindow === preset.value ? 'default' : 'outline'}
                              onClick={() => updateModelConfig(model.id, { contextWindow: preset.value, maxTokens: Math.min(model.maxTokens, Math.floor(preset.value / 2)) })}
                            >
                              {preset.label}
                            </Button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1" role="group" aria-label={`${model.id} 最大输出`}>
                          <span className="text-muted-foreground">最大输出</span>
                          {MAX_TOKENS_PRESETS.filter(p => p.value < model.contextWindow).map(preset => (
                            <Button
                              key={preset.value}
                              type="button"
                              size="xs"
                              variant={model.maxTokens === preset.value ? 'default' : 'outline'}
                              onClick={() => updateModelConfig(model.id, { maxTokens: preset.value })}
                            >
                              {preset.label}
                            </Button>
                          ))}
                        </div>
                        <label className="flex items-center gap-1.5">
                          <Checkbox checked={model.reasoning} onCheckedChange={checked => updateModelConfig(model.id, { reasoning: Boolean(checked) })} aria-label={`${model.id} 思考推理`} />
                          <span className="text-muted-foreground">思考推理</span>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <Checkbox checked={model.images} onCheckedChange={checked => updateModelConfig(model.id, { images: Boolean(checked) })} aria-label={`${model.id} 看图`} />
                          <span className="text-muted-foreground">看图</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3 rounded-lg border border-border bg-card p-4" aria-label="上下文与自动压缩">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-medium">上下文与自动压缩</h3>
              <p className="text-xs text-muted-foreground">根据每个模型的上下文窗口动态调整后台压缩与阻塞压缩水位。</p>
            </div>
            <Switch
              checked={draft.compaction.enabled}
              onCheckedChange={enabled => { invalidate(); setDraft(current => ({ ...current, compaction: { ...current.compaction, enabled } })); }}
              aria-label="自动压缩上下文"
            />
          </div>
          {draft.compaction.enabled && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-muted-foreground">触发水位：</span>
                {([75, 85, 90] as const).map(percent => (
                  <Button
                    key={percent}
                    type="button"
                    size="xs"
                    variant={draft.compaction.thresholdPercent === percent ? 'default' : 'outline'}
                    onClick={() => { invalidate(); setDraft(current => ({ ...current, compaction: { ...current.compaction, thresholdPercent: percent } })); }}
                  >
                    {percent}%
                  </Button>
                ))}
              </div>
              <span className="font-mono text-muted-foreground">
                默认模型（{compact(previewWindow)}）：后台 {compact(compactionPreview.backgroundAt)} · 阻塞 {compact(compactionPreview.blockingAt)}
              </span>
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <Button type="button" variant="outline" disabled={!testable || busy !== null} onClick={() => void run('test')}>{busy === 'test' ? '测试中…' : '测试连接'}</Button>
          <Button disabled={!valid || busy !== null} type="submit">{busy === 'save' ? '保存中…' : '保存模型'}</Button>
        </div>
      </fieldset>
      {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
