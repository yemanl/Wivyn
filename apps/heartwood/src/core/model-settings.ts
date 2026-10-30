import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ModelInputSchema, ModelProbeInputSchema, type ModelInput, type ModelProbeInput, type ModelStatus } from '@wivyn/accord';
import { createProviderConfiguration, GATEWAY_CONTEXT_WINDOW, type ProviderConfiguration } from '../provider.js';
import { ModelProbeError, probeModel } from './model-probe.js';

export function normalizedModelEndpoint(value: string) { return new URL(value).href.replace(/\/+$/, ''); }

export async function openModelSettings(home: string, env: NodeJS.ProcessEnv = process.env) {
  const path = join(home, 'config.json');
  let current: ModelInput | undefined;
  try { current = ModelInputSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new Error('invalid_model_config'); }
  const environment = env.WIVYN_MODEL_ENABLED === '1' ? ModelInputSchema.safeParse({
    providers: [{
      id: 'wivyn-gateway',
      name: 'Wivyn gateway',
      baseUrl: env.WIVYN_MODEL_BASE_URL,
      enabled: true,
      apiKey: env.WIVYN_MODEL_API_KEY?.trim(),
      models: (() => {
        try {
          const primary = env.WIVYN_MODEL_ID?.trim();
          if (!primary) return [];
          const extra = JSON.parse(env.WIVYN_MODEL_IDS ?? '[]');
          if (!Array.isArray(extra)) return [];
          return [...new Set([primary, ...extra])].map(id => ({ id: String(id), contextWindow: GATEWAY_CONTEXT_WINDOW, maxTokens: 4_096, reasoning: false }));
        } catch { return []; }
      })(),
    }],
    defaultModel: { provider: 'wivyn-gateway', modelId: env.WIVYN_MODEL_ID?.trim() ?? '' },
    compaction: { enabled: true, thresholdPercent: 85 },
  }).data : undefined;

  function effective() { return current ?? environment; }
  function resolveKey(providerId: string, baseUrl: string, apiKey?: string) {
    if (apiKey?.trim()) return apiKey.trim();
    const target = normalizedModelEndpoint(baseUrl);
    const prev = effective();
    const matched = prev?.providers.find(item => item.id === providerId && normalizedModelEndpoint(item.baseUrl) === target)
      ?? (prev?.providers.length === 1 && normalizedModelEndpoint(prev.providers[0]!.baseUrl) === target ? prev.providers[0] : undefined);
    return matched?.apiKey?.trim();
  }
  function credentials(input: ModelInput): ModelInput {
    return {
      ...input,
      providers: input.providers.map(item => {
        const apiKey = resolveKey(item.id, item.baseUrl, item.apiKey);
        if (item.enabled && !apiKey) throw new ModelProbeError('key_required');
        return { ...item, ...(apiKey ? { apiKey } : { apiKey: undefined }) };
      }),
    };
  }
  function provider(input = current) {
    return input ? createProviderConfiguration(input) : undefined;
  }
  let queue = Promise.resolve();
  return {
    provider,
    source(): 'file' | 'environment' | 'none' { return current ? 'file' : environment ? 'environment' : 'none'; },
    status(): ModelStatus {
      const input = effective();
      if (!input) return null;
      const providers = input.providers.map(({ apiKey, ...item }) => ({ ...item, configured: Boolean(apiKey) }));
      const defaultProvider = providers.find(item => item.id === input.defaultModel.provider && item.enabled);
      return { providers, defaultModel: input.defaultModel, compaction: input.compaction, configured: Boolean(defaultProvider?.configured) };
    },
    async probe(input: ModelProbeInput, operation: 'model_discover' | 'model_test') {
      const parsed = ModelProbeInputSchema.safeParse(input);
      if (!parsed.success || (operation === 'model_test' && !parsed.data.modelId)) throw new ModelProbeError('url');
      const apiKey = resolveKey(parsed.data.provider, parsed.data.baseUrl, parsed.data.apiKey);
      if (!apiKey) throw new ModelProbeError('key_required');
      return probeModel({ ...parsed.data, apiKey }, operation);
    },
    save(input: ModelInput): Promise<ProviderConfiguration> {
      const operation = queue.then(async () => {
        const parsed = ModelInputSchema.parse(input);
        const next = credentials(parsed);
        const configured = provider(next);
        if (!configured || configured.readiness !== 'ready') throw new Error('invalid_model_config');
        const temporary = path + '.' + randomUUID();
        await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
        current = next;
        return configured;
      });
      queue = operation.then(() => {}, () => {});
      return operation;
    },
  };
}
