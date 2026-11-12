import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { Models } from '@earendil-works/pi-ai/models';
import { ModelInputSchema, ModuleError, type AgentReadiness, type CompactionPreference, type ModelInput, type ModelStatus, type ThinkingLevel } from '@wivyn/protocol';
import { ModelProbeError } from './probe.js';

export const GATEWAY_CONTEXT_WINDOW = 32_768;
const GATEWAY = 'wivyn-gateway';
const DEFAULT_COMPACTION: CompactionPreference = { enabled: true, thresholdPercent: 85 };

/** The live model setup: the providers Pi AI can call and the default model for conversations. */
export type ProviderConfiguration = {
  models: Models;
  readiness: AgentReadiness;
  model: { provider: string; modelId: string } | undefined;
  compaction: CompactionPreference;
  thinking: ReadonlyMap<string, ThinkingLevel>;
};

/** Where the configuration came from: an input, or the reason there is none to use. */
type Source = ModelInput | 'not_configured' | 'misconfigured';

export function providerConfiguration(input: Source): ProviderConfiguration {
  const models = createModels();
  const thinking = new Map<string, ThinkingLevel>();
  if (input === 'not_configured' || input === 'misconfigured') return { models, readiness: input, model: undefined, compaction: DEFAULT_COMPACTION, thinking };
  const enabled = input.providers.filter(item => item.enabled);
  const defaultProvider = enabled.find(item => item.id === input.defaultModel.provider);
  if (!defaultProvider || !defaultProvider.models.some(item => item.id === input.defaultModel.modelId)) return { models, readiness: 'misconfigured', model: undefined, compaction: input.compaction, thinking };
  if (!defaultProvider.apiKey?.trim()) return { models, readiness: 'not_configured', model: undefined, compaction: input.compaction, thinking };
  const baseApi = openAICompletionsApi();
  // A provider redirect must never carry the key to another host.
  const api = {
    ...baseApi,
    streamSimple(model: Parameters<typeof baseApi.streamSimple>[0], transcript: Parameters<typeof baseApi.streamSimple>[1], options?: Parameters<typeof baseApi.streamSimple>[2]) {
      return baseApi.streamSimple(model, transcript, { ...options, fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }) });
    },
  };
  for (const item of enabled) {
    const key = item.apiKey?.trim();
    if (!key) continue;
    const baseUrl = new URL(item.baseUrl).href;
    for (const model of item.models) {
      thinking.set(`${item.id}/${model.id}`, model.reasoning ? (model.thinking ?? 'medium') : 'off');
    }
    models.setProvider(createProvider({
      id: item.id,
      name: item.name,
      baseUrl,
      auth: { apiKey: { name: item.name + ' key', resolve: async () => ({ auth: { apiKey: key } }) } },
      models: item.models.map(model => ({
        id: model.id, name: model.label ?? model.id, api: 'openai-completions', provider: item.id, baseUrl, reasoning: model.reasoning,
        input: model.images ? ['text', 'image'] : ['text'], contextWindow: model.contextWindow, maxTokens: model.maxTokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      api,
    }));
  }
  return { models, readiness: 'ready', model: { ...input.defaultModel }, compaction: input.compaction, thinking };
}

/**
 * The gateway in the environment, used while `config.json` does not exist: `WIVYN_MODEL_ENABLED=1` with
 * `WIVYN_MODEL_BASE_URL` (https, or http on loopback), `WIVYN_MODEL_ID`, optional `WIVYN_MODEL_IDS` (a JSON array)
 * and `WIVYN_MODEL_API_KEY`. Ambient keys of other tools are never read.
 */
export function environmentSource(env: NodeJS.ProcessEnv): Source {
  if (!env.WIVYN_MODEL_ENABLED || env.WIVYN_MODEL_ENABLED === '0') return 'not_configured';
  const modelId = env.WIVYN_MODEL_ID?.trim();
  if (env.WIVYN_MODEL_ENABLED !== '1' || !modelId) return 'misconfigured';
  let base: URL;
  try { base = new URL(env.WIVYN_MODEL_BASE_URL ?? ''); } catch { return 'misconfigured'; }
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))) return 'misconfigured';
  let extra: string[];
  try { extra = z.array(z.string().trim().min(1).max(200)).max(63).parse(JSON.parse(env.WIVYN_MODEL_IDS ?? '[]')); } catch { return 'misconfigured'; }
  const apiKey = env.WIVYN_MODEL_API_KEY?.trim();
  const parsed = ModelInputSchema.safeParse({
    providers: [{ id: GATEWAY, name: 'Wivyn gateway', baseUrl: base.href, enabled: true, ...(apiKey ? { apiKey } : {}),
      models: [...new Set([modelId, ...extra])].map(id => ({ id, contextWindow: GATEWAY_CONTEXT_WINDOW, maxTokens: 4_096, reasoning: false })) }],
    defaultModel: { provider: GATEWAY, modelId },
    compaction: DEFAULT_COMPACTION,
  });
  return parsed.success ? parsed.data : 'misconfigured';
}

export const normalizedEndpoint = (value: string) => new URL(value).href.replace(/\/+$/, '');

/**
 * `~/.wivyn/config.json`, written atomically with mode 0600. A saved provider without a new key keeps the key it had
 * for the same id and endpoint, so the window never needs to read a key back.
 */
export async function openConfigFile(home: string, env: NodeJS.ProcessEnv) {
  const path = join(home, 'config.json');
  let file: ModelInput | undefined;
  try { file = ModelInputSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new ModuleError('invalid_model_config'); }
  const environment = environmentSource(env);
  const effective = (): Source => file ?? environment;
  let queue = Promise.resolve();

  function keyFor(providerId: string, baseUrl: string, apiKey?: string) {
    if (apiKey?.trim()) return apiKey.trim();
    const target = normalizedEndpoint(baseUrl);
    const previous = effective();
    if (typeof previous === 'string') return undefined;
    const matched = previous.providers.find(item => item.id === providerId && normalizedEndpoint(item.baseUrl) === target)
      ?? (previous.providers.length === 1 && normalizedEndpoint(previous.providers[0]!.baseUrl) === target ? previous.providers[0] : undefined);
    return matched?.apiKey?.trim();
  }

  return {
    keyFor,
    configuration: () => providerConfiguration(effective()),
    source: (): 'file' | 'environment' | 'none' => file ? 'file' : typeof environment !== 'string' ? 'environment' : 'none',
    /** The effective configuration without keys. */
    status(): ModelStatus {
      const input = effective();
      if (typeof input === 'string') return null;
      const providers = input.providers.map(({ apiKey, ...item }) => ({ ...item, configured: Boolean(apiKey) }));
      const defaultProvider = providers.find(item => item.id === input.defaultModel.provider && item.enabled);
      return { providers, defaultModel: input.defaultModel, compaction: input.compaction, configured: Boolean(defaultProvider?.configured) };
    },
    save(input: ModelInput): Promise<ProviderConfiguration> {
      const operation = queue.then(async () => {
        const next = { ...input, providers: input.providers.map(item => {
          const apiKey = keyFor(item.id, item.baseUrl, item.apiKey);
          if (item.enabled && !apiKey) throw new ModelProbeError('key_required');
          return { ...item, apiKey };
        }) };
        const configured = providerConfiguration(next);
        if (configured.readiness !== 'ready') throw new ModuleError('invalid_model_config');
        const temporary = `${path}.${randomUUID()}`;
        await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
        file = next;
        return configured;
      });
      queue = operation.then(() => {}, () => {});
      return operation;
    },
  };
}
