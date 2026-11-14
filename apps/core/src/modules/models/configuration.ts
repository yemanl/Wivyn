import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createModels, createProvider, type AssistantMessage, type ProviderStreams, type TranscriptContext } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import type { Models } from '@earendil-works/pi-ai/models';
import {
  ModelInputSchema,
  ModuleError,
  ProviderApiSchema,
  type AgentReadiness,
  type CompactionPreference,
  type ModelInput,
  type ModelSlots,
  type ModelStatus,
  type ProviderApi,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { embeddingTarget } from './embedding.js';
import { googleGenerativeAiRedirectSafeApi, normalizeGoogleBaseUrl, redirectSafeFetch } from './google-adapter.js';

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
  slots: ModelSlots;
};

/** Where the configuration came from: an input, or the reason there is none to use. */
type Source = ModelInput | 'not_configured' | 'misconfigured';

export function isLoopbackHttpEndpoint(rawBaseUrl: string): boolean {
  try {
    const parsed = new URL(rawBaseUrl);
    return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizedEndpoint(value: string, api: ProviderApi = 'openai-completions'): string {
  if (api === 'google-generative-ai') {
    return normalizeGoogleBaseUrl(value);
  }
  const url = new URL(value);
  let pathname = url.pathname.replace(/\/+$/, '');
  if (api === 'anthropic-messages' && pathname.endsWith('/v1')) {
    pathname = pathname.slice(0, -3);
  }
  url.pathname = pathname || '/';
  return url.href.replace(/\/+$/, '');
}

function endpointSignatureTag(endpoint: string, api: ProviderApi): string {
  return createHash('sha256').update(`${api}|${endpoint}`).digest('hex').slice(0, 16);
}

type TaggedAssistantMessage = AssistantMessage & { wivynEndpoint?: string };

/**
 * `pi-ai`'s `transformMessages` checks `provider + api + model.id` without `baseUrl`. When the owner points an existing
 * provider at another backend URL, strip opaque signatures/redacted blocks bound to the old backend so the new backend
 * never receives foreign encrypted signatures.
 */
function sanitizeTranscriptForEndpoint(
  transcript: TranscriptContext,
  providerId: string,
  api: ProviderApi,
  modelId: string,
  expectedEndpointTag: string,
): TranscriptContext {
  let mutated = false;
  const messages = transcript.messages.map(msg => {
    if (msg.role !== 'assistant') return msg;
    const assistant = msg as TaggedAssistantMessage;
    const matchesModelIdentity = assistant.provider === providerId && assistant.api === api && assistant.model === modelId;
    if (!matchesModelIdentity) return msg;
    if (assistant.wivynEndpoint === expectedEndpointTag) return msg;

    let contentChanged = false;
    const nextContent: AssistantMessage['content'] = assistant.content.flatMap((block): AssistantMessage['content'] => {
      if (block.type === 'thinking') {
        if (block.redacted) {
          contentChanged = true;
          return [];
        }
        if (block.thinkingSignature !== undefined) {
          contentChanged = true;
          if (!block.thinking.trim()) return [];
          const { thinkingSignature: _, ...rest } = block;
          return [rest];
        }
        return [block];
      }
      if (block.type === 'text' && block.textSignature !== undefined) {
        contentChanged = true;
        const { textSignature: _, ...rest } = block;
        return [rest];
      }
      if (block.type === 'toolCall' && block.thoughtSignature !== undefined) {
        contentChanged = true;
        const { thoughtSignature: _, ...rest } = block;
        return [rest];
      }
      return [block];
    });
    if (!contentChanged) return msg;
    mutated = true;
    const sanitized: AssistantMessage = { ...assistant, content: nextContent };
    return sanitized;
  });
  return mutated ? { ...transcript, messages } : transcript;
}

const noRedirectFetch: typeof fetch = redirectSafeFetch;

function baseStreamsFor(api: ProviderApi): ProviderStreams {
  switch (api) {
    case 'openai-completions':
      return openAICompletionsApi();
    case 'openai-responses':
      return openAIResponsesApi();
    case 'anthropic-messages':
      return anthropicMessagesApi();
    case 'google-generative-ai':
      return googleGenerativeAiRedirectSafeApi();
  }
}

function createGuardedStreams(api: ProviderApi, providerId: string, endpointTag: string): ProviderStreams {
  const base = baseStreamsFor(api);

  const wrapStream = <Opts extends { fetch?: typeof fetch } | undefined>(
    invoke: (model: any, transcript: TranscriptContext, options?: Opts) => ReturnType<ProviderStreams['streamSimple']>,
  ) => (model: any, transcript: TranscriptContext, options?: Opts) => {
    const cleanTranscript = sanitizeTranscriptForEndpoint(transcript, providerId, api, model.id, endpointTag);
    const mergedOptions = (api === 'google-generative-ai'
      ? { ...options }
      : { ...options, fetch: noRedirectFetch }) as Opts;
    const inner = invoke(model, cleanTranscript, mergedOptions);
    const outer = new AssistantMessageEventStream();
    void (async () => {
      try {
        for await (const event of inner) {
          if (event.type === 'done') {
            (event.message as TaggedAssistantMessage).wivynEndpoint = endpointTag;
            outer.push(event);
          } else if (event.type === 'error') {
            (event.error as TaggedAssistantMessage).wivynEndpoint = endpointTag;
            outer.push(event);
          } else {
            (event.partial as TaggedAssistantMessage).wivynEndpoint = endpointTag;
            outer.push(event);
          }
        }
        outer.end();
      } catch (error) {
        outer.end();
        throw error;
      }
    })();
    return outer;
  };

  return {
    stream: wrapStream(base.stream),
    streamSimple: wrapStream(base.streamSimple),
    ...(base.fetchDeferred ? { fetchDeferred: (model, handle, opts) => base.fetchDeferred!(model, handle, { ...opts, fetch: noRedirectFetch }) } : {}),
    ...(base.cancelDeferred ? { cancelDeferred: (model, handle, opts) => base.cancelDeferred!(model, handle, { ...opts, fetch: noRedirectFetch }) } : {}),
  };
}

export function providerConfiguration(input: Source): ProviderConfiguration {
  const models = createModels();
  const thinking = new Map<string, ThinkingLevel>();
  if (input === 'not_configured' || input === 'misconfigured') {
    return { models, readiness: input, model: undefined, compaction: DEFAULT_COMPACTION, thinking, slots: {} };
  }
  const enabled = input.providers.filter(item => item.enabled);
  const defaultProvider = enabled.find(item => item.id === input.defaultModel.provider);
  if (!defaultProvider || !defaultProvider.models.some(item => item.id === input.defaultModel.modelId)) {
    return { models, readiness: 'misconfigured', model: undefined, compaction: input.compaction, thinking, slots: {} };
  }
  if (!defaultProvider.apiKey?.trim()) {
    return { models, readiness: 'not_configured', model: undefined, compaction: input.compaction, thinking, slots: {} };
  }

  for (const item of enabled) {
    const key = item.apiKey?.trim();
    if (!key) continue;
    const api: ProviderApi = item.api ?? 'openai-completions';
    const baseUrl = normalizedEndpoint(item.baseUrl, api);
    const endpointTag = endpointSignatureTag(baseUrl, api);
    for (const model of item.models) {
      thinking.set(`${item.id}/${model.id}`, model.reasoning ? (model.thinking ?? 'medium') : 'off');
    }
    models.setProvider(createProvider({
      id: item.id,
      name: item.name,
      baseUrl,
      auth: { apiKey: { name: item.name + ' key', resolve: async () => ({ auth: { apiKey: key } }) } },
      models: item.models.map(model => ({
        id: model.id,
        name: model.label ?? model.id,
        api,
        provider: item.id,
        baseUrl,
        reasoning: model.reasoning,
        input: model.images ? ['text', 'image'] : ['text'],
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      api: createGuardedStreams(api, item.id, endpointTag),
    }));
  }
  return { models, readiness: 'ready', model: { ...input.defaultModel }, compaction: input.compaction, thinking, slots: input.slots ?? {} };
}

/**
 * The gateway in the environment, used while `config.json` does not exist: `WIVYN_MODEL_ENABLED=1` with
 * `WIVYN_MODEL_BASE_URL` (https, or http on loopback), `WIVYN_MODEL_ID`, optional `WIVYN_MODEL_API`
 * (`openai-completions` | `openai-responses` | `anthropic-messages` | `google-generative-ai`), optional
 * `WIVYN_MODEL_IDS` (a JSON array) and `WIVYN_MODEL_API_KEY`. Ambient keys of other tools are never read.
 */
export function environmentSource(env: NodeJS.ProcessEnv): Source {
  if (!env.WIVYN_MODEL_ENABLED || env.WIVYN_MODEL_ENABLED === '0') return 'not_configured';
  const modelId = env.WIVYN_MODEL_ID?.trim();
  if (env.WIVYN_MODEL_ENABLED !== '1' || !modelId) return 'misconfigured';
  const rawApi = env.WIVYN_MODEL_API?.trim();
  const parsedApi = rawApi ? ProviderApiSchema.safeParse(rawApi) : { success: true as const, data: 'openai-completions' as const };
  if (!parsedApi.success) return 'misconfigured';
  let base: URL;
  try { base = new URL(env.WIVYN_MODEL_BASE_URL ?? ''); } catch { return 'misconfigured'; }
  if (base.username || base.password || base.search || base.hash ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))) return 'misconfigured';
  let extra: string[];
  try { extra = z.array(z.string().trim().min(1).max(200)).max(63).parse(JSON.parse(env.WIVYN_MODEL_IDS ?? '[]')); } catch { return 'misconfigured'; }
  const apiKey = env.WIVYN_MODEL_API_KEY?.trim();
  const parsed = ModelInputSchema.safeParse({
    providers: [{
      id: GATEWAY,
      name: 'Wivyn gateway',
      api: parsedApi.data,
      baseUrl: base.href,
      enabled: true,
      ...(apiKey ? { apiKey } : {}),
      models: [...new Set([modelId, ...extra])].map(id => ({ id, contextWindow: GATEWAY_CONTEXT_WINDOW, maxTokens: 4_096, reasoning: false })),
    }],
    defaultModel: { provider: GATEWAY, modelId },
    compaction: DEFAULT_COMPACTION,
  });
  return parsed.success ? parsed.data : 'misconfigured';
}

/**
 * `<home>/config.json`, written atomically with mode 0600. A saved provider without a new key keeps the key it had
 * only when `id`, normalized `baseUrl` and `api` all match, so keys never migrate across endpoints or protocols.
 */
export async function openConfigFile(home: string, env: NodeJS.ProcessEnv) {
  const path = join(home, 'config.json');
  let file: ModelInput | undefined;
  try { file = ModelInputSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw new ModuleError('invalid_model_config'); }
  const environment = environmentSource(env);
  const effective = (): Source => file ?? environment;
  let queue = Promise.resolve();

  function keyFor(providerId: string, baseUrl: string, api: ProviderApi = 'openai-completions', apiKey?: string): string | undefined {
    if (apiKey?.trim()) return apiKey.trim();
    const target = normalizedEndpoint(baseUrl, api);
    const previous = effective();
    if (typeof previous === 'string') return undefined;
    const sameEndpointAndApi = (candidate: ModelInput['providers'][number]) =>
      (candidate.api ?? 'openai-completions') === api && normalizedEndpoint(candidate.baseUrl, api) === target;
    const matched = previous.providers.find(item => item.id === providerId && sameEndpointAndApi(item))
      ?? (previous.providers.length === 1 && sameEndpointAndApi(previous.providers[0]!) ? previous.providers[0] : undefined);
    return matched?.apiKey?.trim();
  }

  return {
    keyFor,
    /** Every key the effective configuration holds, saved or from the environment, for redaction inside the core. */
    keys(): string[] {
      const current = effective();
      return typeof current === 'string' ? [] : current.providers.flatMap(item => item.apiKey?.trim() ? [item.apiKey.trim()] : []);
    },
    configuration: () => providerConfiguration(effective()),
    /** Where the Embedding model is reached, with its key; undefined when none can be called. */
    embedding() {
      const current = effective();
      return embeddingTarget(current, typeof current === 'string' ? undefined : current.embedding);
    },
    source: (): 'file' | 'environment' | 'none' => file ? 'file' : typeof environment !== 'string' ? 'environment' : 'none',
    /** The effective configuration without keys. */
    status(): ModelStatus {
      const current = effective();
      if (typeof current === 'string') return null;
      const configured = providerConfiguration(current).readiness === 'ready';
      return {
        providers: current.providers.map(({ apiKey, ...provider }) => ({
          ...provider,
          api: provider.api ?? 'openai-completions',
          configured: Boolean(apiKey?.trim()),
        })),
        defaultModel: current.defaultModel,
        compaction: current.compaction,
        ...(current.slots ? { slots: current.slots } : {}),
        ...(current.embedding ? { embedding: current.embedding } : {}),
        configured,
      };
    },
    save(input: ModelInput) {
      const next = queue.then(async () => {
        const providers = input.providers.map(provider => {
          const api: ProviderApi = provider.api ?? 'openai-completions';
          const apiKey = keyFor(provider.id, provider.baseUrl, api, provider.apiKey);
          if (provider.enabled && !apiKey) throw new ModuleError('key_required');
          return {
            ...provider,
            api,
            baseUrl: normalizedEndpoint(provider.baseUrl, api),
            ...(apiKey ? { apiKey } : {}),
          };
        });
        const saved = ModelInputSchema.parse({ ...input, providers });
        const temporary = join(home, `.config.${randomUUID()}.tmp`);
        await writeFile(temporary, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
        await rename(temporary, path);
        file = saved;
        return providerConfiguration(saved);
      });
      queue = next.then(() => {}, () => {});
      return next;
    },
  };
}
