import { z } from 'zod';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { Models } from '@earendil-works/pi-ai/models';
import { inferModelCapabilities, type AgentReadiness, type CompactionPreference, type ModelInput } from '@wivyn/accord';

export const GATEWAY_CONTEXT_WINDOW = 32_768;

export type ProviderConfiguration = {
  models: Models;
  readiness: AgentReadiness;
  model: { provider: string; modelId: string } | undefined;
  compaction?: CompactionPreference | undefined;
  installDispatchGate?: (gate: (signal: AbortSignal | undefined, body: string) => Promise<{ body: string; check(): void }>) => void;
};

export function createProviderConfiguration(input: ModelInput): ProviderConfiguration {
  const models = createModels();
  const unconfigured = { models, readiness: 'not_configured', model: undefined, compaction: input.compaction } satisfies ProviderConfiguration;
  const enabled = input.providers.filter(item => item.enabled);
  const defaultProvider = enabled.find(item => item.id === input.defaultModel.provider);
  if (!defaultProvider || !defaultProvider.models.some(item => item.id === input.defaultModel.modelId)) {
    return { models, readiness: 'misconfigured', model: undefined, compaction: input.compaction };
  }
  if (!defaultProvider.apiKey?.trim()) return unconfigured;
  let dispatch: ((signal: AbortSignal | undefined, body: string) => Promise<{ body: string; check(): void }>) | undefined;
  const baseApi = openAICompletionsApi();
  const api = {
    ...baseApi,
    streamSimple(model: Parameters<typeof baseApi.streamSimple>[0], transcript: Parameters<typeof baseApi.streamSimple>[1], options?: Parameters<typeof baseApi.streamSimple>[2]) {
      return baseApi.streamSimple(model, transcript, { ...options, fetch: async (url, init) => {
        if (typeof init?.body !== 'string') throw new Error('policy_denied');
        const guarded = dispatch ? await dispatch(options?.signal, init.body) : undefined;
        guarded?.check();
        const body = guarded?.body ?? init.body;
        if (options?.signal?.aborted) throw new Error('policy_denied');
        return fetch(url, { ...init, body, redirect: 'error' });
      } });
    },
  };
  for (const item of enabled) {
    const key = item.apiKey?.trim();
    if (!key) continue;
    const baseUrl = new URL(item.baseUrl).href;
    models.setProvider(createProvider({
      id: item.id,
      name: item.name,
      baseUrl,
      auth: { apiKey: { name: item.name + ' key', resolve: async () => ({ auth: { apiKey: key } }) } },
      models: item.models.map(model => ({
        id: model.id,
        name: model.label ?? model.id,
        api: 'openai-completions',
        provider: item.id,
        baseUrl,
        reasoning: model.reasoning,
        input: ['text'],
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      api,
    }));
  }
  return {
    models,
    readiness: 'ready',
    model: { provider: input.defaultModel.provider, modelId: input.defaultModel.modelId },
    compaction: input.compaction,
    installDispatchGate(gate) { dispatch = gate; },
  };
}

export function providerFromEnvironment(env: NodeJS.ProcessEnv = process.env): ProviderConfiguration {
  const models = createModels();
  const unconfigured = { models, readiness: 'not_configured', model: undefined } satisfies ProviderConfiguration;
  if (env.WIVYN_MODEL_ENABLED === undefined || env.WIVYN_MODEL_ENABLED === '' || env.WIVYN_MODEL_ENABLED === '0') return unconfigured;
  const invalid = { models, readiness: 'misconfigured', model: undefined } satisfies ProviderConfiguration;
  if (env.WIVYN_MODEL_ENABLED !== '1' || !env.WIVYN_MODEL_ID?.trim()) return invalid;
  let base: URL;
  try { base = new URL(env.WIVYN_MODEL_BASE_URL ?? ''); } catch { return invalid; }
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))) return invalid;
  const key = env.WIVYN_MODEL_API_KEY?.trim();
  if (!key) return unconfigured;
  const provider = 'wivyn-gateway';
  const modelId = env.WIVYN_MODEL_ID.trim();
  let modelIds: string[];
  try { modelIds = z.array(z.string().trim().min(1).max(200)).max(63).parse(JSON.parse(env.WIVYN_MODEL_IDS ?? '[]')); } catch { return invalid; }
  return createProviderConfiguration({
    providers: [{
      id: provider,
      name: 'Wivyn gateway',
      baseUrl: base.href,
      enabled: true,
      apiKey: key,
      models: [...new Set([modelId, ...modelIds])].map(id => ({ id, ...inferModelCapabilities(id), contextWindow: GATEWAY_CONTEXT_WINDOW, maxTokens: 4_096, reasoning: false })),
    }],
    defaultModel: { provider, modelId },
    compaction: { enabled: true, thresholdPercent: 85 },
  });
}
