import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createModels, createProvider, type Api, type AssistantMessage, type Model, type ProviderStreams, type ThinkingLevelMap, type TranscriptContext } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import type { Models } from '@earendil-works/pi-ai/models';
import {
  ModelInputSchema,
  ModuleError,
  ProviderApiSchema,
  resolveThinkingLevel,
  ThinkingLevelSchema,
  type AgentReadiness,
  type CompactionPreference,
  type GatewayModel,
  type ModelInput,
  type ModelSlots,
  type ModelStatus,
  type ProviderApi,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { composeProviderPayload } from '../../runtime/internal-context.js';
import { embeddingTarget } from './embedding.js';
import { googleGenerativeAiRedirectSafeApi, normalizeGoogleBaseUrl, redirectSafeFetch } from './google-adapter.js';

export const GATEWAY_CONTEXT_WINDOW = 32_768;
export const GATEWAY = 'wivyn-gateway';
const DEFAULT_COMPACTION: CompactionPreference = { enabled: true, thresholdPercent: 85 };

/** The live model setup: the gateway Pi AI can call and the default model for conversations. */
export type ProviderConfiguration = {
  models: Models;
  readiness: AgentReadiness;
  model: { provider: string; modelId: string } | undefined;
  compaction: CompactionPreference;
  thinking: ReadonlyMap<string, ThinkingLevel>;
  thinkingLevels: ReadonlyMap<string, readonly ThinkingLevel[]>;
  slots: ModelSlots;
  gatewayName: string;
  groups: ReadonlyMap<string, string>;
};

const PI_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

function buildThinkingLevelMap(model: GatewayModel): ThinkingLevelMap | undefined {
  if (!model.reasoning) return undefined;
  const levels = model.thinkingLevels;
  if (!levels || levels.length === 0) {
    // Gateway didn't advertise per-model levels: enable standard stops including max so pi-ai doesn't clamp max -> high.
    return {
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: null,
      max: 'max',
    };
  }
  const set = new Set(levels);
  const map: ThinkingLevelMap = {};
  for (const level of PI_THINKING_LEVELS) {
    if (level === 'off') {
      map.off = set.has('off') ? 'none' : null;
    } else {
      map[level] = set.has(level) ? level : null;
    }
  }
  return map;
}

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
 * `pi-ai`'s `transformMessages` checks `provider + api + model.id` without `baseUrl`. When the owner points the
 * gateway at another backend URL, strip opaque signatures/redacted blocks bound to the old backend so the new backend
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

  const wrapStream = <Opts extends { fetch?: typeof fetch; onPayload?: (payload: unknown, model: Model<Api>) => unknown } | undefined>(
    invoke: (model: Model<Api>, transcript: TranscriptContext, options?: Opts) => ReturnType<ProviderStreams['streamSimple']>,
  ) => (model: Model<Api>, transcript: TranscriptContext, options?: Opts) => {
    const cleanTranscript = sanitizeTranscriptForEndpoint(transcript, providerId, api, model.id, endpointTag);
    let effectiveModel = model;
    const callerOnPayload = options?.onPayload;
    const composedOnPayload =
      api === 'google-generative-ai'
        ? callerOnPayload
        : async (payload: unknown, targetModel: Model<Api>) => {
            const normalized = composeProviderPayload(api, payload, cleanTranscript.messages);
            if (!callerOnPayload) return normalized;
            const callerNext = await callerOnPayload(normalized, targetModel);
            return callerNext !== undefined ? callerNext : normalized;
          };
    let mergedOptions = (api === 'google-generative-ai'
      ? { ...options }
      : { ...options, fetch: noRedirectFetch, onPayload: composedOnPayload }) as Opts;
    // pi-ai's built-in thinking ladder stops at "max"; forward "ultra" natively through a per-call thinkingLevelMap.
    if ((mergedOptions as { reasoning?: string } | undefined)?.reasoning === 'ultra') {
      effectiveModel = {
        ...model,
        thinkingLevelMap: { ...model.thinkingLevelMap, max: 'ultra' },
      };
      mergedOptions = { ...mergedOptions, reasoning: 'max' } as Opts;
    }
    const inner = invoke(effectiveModel, cleanTranscript, mergedOptions);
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

function effectiveGatewayKey(baseUrl: string, apiKey?: string): string | undefined {
  const explicit = apiKey?.trim();
  if (explicit) return explicit;
  return isLoopbackHttpEndpoint(baseUrl) ? 'magpie-local' : undefined;
}

function parseHostname(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Derive wire-protocol-safe Pi AI `compat` overrides for models routed through `wivyn-gateway`.
 * - `openai-responses`: standard Responses API `input[]` accepts mid-conversation system/developer
 *   updates natively, avoiding `collapseSystemMessages()` prefix invalidation.
 * - `openai-completions`: enables mid-conversation system updates only for `api.openai.com`
 *   (strict non-OpenAI proxies can reject mid-conversation `system` roles), and restores
 *   Anthropic `cache_control` + session affinity for OpenRouter Claude routes masked by `provider: 'wivyn-gateway'`.
 * - `anthropic-messages`: keeps `supportsMidConvoSystemMessages: false` because standard `/v1/messages`
 *   only allows `user`/`assistant` roles in `messages[]`, while enabling OpenRouter session affinity when applicable.
 */
export function buildModelCompat(
  api: ProviderApi,
  baseUrl: string,
  modelId: string,
): Record<string, unknown> | undefined {
  const host = parseHostname(baseUrl);
  const isOpenRouter = host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  const isOpenAI = host === 'api.openai.com';

  if (api === 'openai-responses') {
    return {
      supportsMidConvoSystemMessages: true,
      ...(isOpenRouter ? { sessionAffinityFormat: 'openrouter' } : {}),
    };
  }

  if (api === 'openai-completions') {
    if (isOpenAI) {
      return { supportsMidConvoSystemMessages: true };
    }
    if (isOpenRouter) {
      return {
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: 'openrouter',
        ...(modelId.startsWith('anthropic/') ? { cacheControlFormat: 'anthropic' } : {}),
      };
    }
    return undefined;
  }

  if (api === 'anthropic-messages') {
    if (isOpenRouter) {
      return {
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: 'openrouter',
      };
    }
    return undefined;
  }

  return undefined;
}

export function providerConfiguration(input: Source): ProviderConfiguration {
  const models = createModels();
  const thinking = new Map<string, ThinkingLevel>();
  const thinkingLevels = new Map<string, readonly ThinkingLevel[]>();
  const groups = new Map<string, string>();
  if (input === 'not_configured' || input === 'misconfigured') {
    return { models, readiness: input, model: undefined, compaction: DEFAULT_COMPACTION, thinking, thinkingLevels, slots: {}, gatewayName: 'Magpie', groups };
  }
  const gw = input.gateway;
  if (!gw.models.some(item => item.id === input.defaultModel)) {
    return { models, readiness: 'misconfigured', model: undefined, compaction: input.compaction, thinking, thinkingLevels, slots: {}, gatewayName: gw.name, groups };
  }
  const key = effectiveGatewayKey(gw.baseUrl, gw.apiKey);
  if (!key) {
    return { models, readiness: 'not_configured', model: undefined, compaction: input.compaction, thinking, thinkingLevels, slots: {}, gatewayName: gw.name, groups };
  }

  const api: ProviderApi = gw.api ?? 'openai-completions';
  const baseUrl = normalizedEndpoint(gw.baseUrl, api);
  const endpointTag = endpointSignatureTag(baseUrl, api);
  for (const model of gw.models) {
    const refKey = `${GATEWAY}/${model.id}`;
    if (model.reasoning && model.thinkingLevels && model.thinkingLevels.length > 0) {
      thinkingLevels.set(refKey, model.thinkingLevels);
    }
    thinking.set(refKey, model.reasoning ? resolveThinkingLevel(model.thinking, model.thinkingLevels) : 'off');
    if (model.group) groups.set(model.id, model.group);
  }
  models.setProvider(createProvider({
    id: GATEWAY,
    name: gw.name,
    baseUrl,
    auth: { apiKey: { name: gw.name + ' key', resolve: async () => ({ auth: { apiKey: key } }) } },
    models: gw.models.map(model => {
      const thinkingLevelMap = buildThinkingLevelMap(model);
      const compat = buildModelCompat(api, baseUrl, model.id);
      return {
        id: model.id,
        name: model.label ?? model.id,
        api,
        provider: GATEWAY,
        baseUrl,
        reasoning: model.reasoning,
        ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
        ...(compat ? { compat } : {}),
        input: model.images ? ['text', 'image'] : ['text'],
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    }),
    api: createGuardedStreams(api, GATEWAY, endpointTag),
  }));

  return {
    models,
    readiness: 'ready',
    model: { provider: GATEWAY, modelId: input.defaultModel },
    compaction: input.compaction,
    thinking,
    thinkingLevels,
    slots: input.slots ?? {},
    gatewayName: gw.name,
    groups,
  };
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
  try { extra = z.array(z.string().trim().min(1).max(200)).max(255).parse(JSON.parse(env.WIVYN_MODEL_IDS ?? '[]')); } catch { return 'misconfigured'; }
  const apiKey = env.WIVYN_MODEL_API_KEY?.trim();
  const parsed = ModelInputSchema.safeParse({
    gateway: {
      name: 'Wivyn gateway',
      api: parsedApi.data,
      baseUrl: base.href,
      ...(apiKey ? { apiKey } : {}),
      models: [...new Set([modelId, ...extra])].map(id => ({ id, contextWindow: GATEWAY_CONTEXT_WINDOW, maxTokens: 4_096, reasoning: false })),
    },
    defaultModel: modelId,
    compaction: DEFAULT_COMPACTION,
  });
  return parsed.success ? parsed.data : 'misconfigured';
}

const LegacyModelRefSchema = z.object({ provider: z.string(), modelId: z.string() });
const LegacyConfigSchema = z.object({
  providers: z.array(z.object({
    id: z.string(),
    name: z.string(),
    api: ProviderApiSchema.optional(),
    baseUrl: z.string(),
    enabled: z.boolean().default(true),
    apiKey: z.string().optional(),
    models: z.array(z.object({
      id: z.string(),
      label: z.string().optional(),
      contextWindow: z.number(),
      maxTokens: z.number(),
      reasoning: z.boolean().default(false),
      thinking: ThinkingLevelSchema.optional(),
      images: z.boolean().default(false),
    })),
  })).min(1),
  defaultModel: LegacyModelRefSchema,
  compaction: z.object({ enabled: z.boolean(), thresholdPercent: z.union([z.literal(75), z.literal(85), z.literal(90)]) }).optional(),
  slots: z.object({ title: LegacyModelRefSchema.optional(), mind: LegacyModelRefSchema.optional() }).optional(),
  embedding: z.object({ provider: z.string(), modelId: z.string(), dimensions: z.number() }).optional(),
});

function migrateLegacyConfig(raw: unknown): ModelInput | undefined {
  const legacy = LegacyConfigSchema.safeParse(raw);
  if (!legacy.success) return undefined;
  const data = legacy.data;
  const chosen = data.providers.find(p => p.id === data.defaultModel.provider && p.enabled)
    ?? data.providers.find(p => p.enabled)
    ?? data.providers[0];
  if (!chosen || chosen.models.length === 0) return undefined;
  const defaultModel = chosen.models.some(m => m.id === data.defaultModel.modelId)
    ? data.defaultModel.modelId
    : chosen.models[0]!.id;
  const migrated = ModelInputSchema.safeParse({
    gateway: {
      name: chosen.name,
      api: chosen.api ?? 'openai-completions',
      baseUrl: chosen.baseUrl,
      ...(chosen.apiKey?.trim() ? { apiKey: chosen.apiKey.trim() } : {}),
      models: chosen.models,
    },
    defaultModel,
    ...(data.compaction ? { compaction: data.compaction } : {}),
    ...(data.slots ? {
      slots: {
        ...(data.slots.title ? { title: data.slots.title.modelId } : {}),
        ...(data.slots.mind ? { mind: data.slots.mind.modelId } : {}),
      },
    } : {}),
    ...(data.embedding ? { embedding: { modelId: data.embedding.modelId, dimensions: data.embedding.dimensions } } : {}),
  });
  return migrated.success ? migrated.data : undefined;
}

function stripRetiredModelSlots(raw: unknown): ModelInput | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (!obj.slots || typeof obj.slots !== 'object' || Array.isArray(obj.slots)) return undefined;
  const slots = obj.slots as Record<string, unknown>;
  if (!('subagentExplorer' in slots) && !('subagentWorker' in slots)) return undefined;
  const { subagentExplorer: _e, subagentWorker: _w, ...remainingSlots } = slots;
  const { slots: _origSlots, ...restObj } = obj;
  const candidate =
    Object.keys(remainingSlots).length > 0 ? { ...restObj, slots: remainingSlots } : restObj;
  const parsed = ModelInputSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

/**
 * `<home>/config.json`, written atomically with mode 0600. A saved gateway without a new key keeps the key it had
 * only when normalized `baseUrl` and `api` both match, so keys never migrate across endpoints or protocols.
 */
export async function openConfigFile(home: string, env: NodeJS.ProcessEnv) {
  const path = join(home, 'config.json');
  let file: ModelInput | undefined;
  let needsRewrite = false;
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    const direct = ModelInputSchema.safeParse(parsed);
    if (direct.success) {
      file = direct.data;
    } else {
      const migrated = stripRetiredModelSlots(parsed) ?? migrateLegacyConfig(parsed);
      if (!migrated) throw new ModuleError('invalid_model_config');
      file = migrated;
      needsRewrite = true;
    }
  } catch (error) {
    if (error instanceof ModuleError) throw error;
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new ModuleError('invalid_model_config');
    }
  }

  if (file && needsRewrite) {
    const temporary = join(home, `.config.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(file, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, path);
  }

  const environment = environmentSource(env);
  const effective = (): Source => file ?? environment;
  let queue = Promise.resolve();

  function keyFor(baseUrl: string, api: ProviderApi = 'openai-completions', apiKey?: string): string | undefined {
    if (apiKey?.trim()) return apiKey.trim();
    const target = normalizedEndpoint(baseUrl, api);
    const previous = effective();
    if (typeof previous === 'string') return undefined;
    const prevApi = previous.gateway.api ?? 'openai-completions';
    if (prevApi === api && normalizedEndpoint(previous.gateway.baseUrl, api) === target) {
      return previous.gateway.apiKey?.trim();
    }
    return undefined;
  }

  async function persist(input: ModelInput): Promise<ProviderConfiguration> {
    const api: ProviderApi = input.gateway.api ?? 'openai-completions';
    const apiKey = keyFor(input.gateway.baseUrl, api, input.gateway.apiKey);
    if (!apiKey && !isLoopbackHttpEndpoint(input.gateway.baseUrl)) throw new ModuleError('key_required');
    const gateway = {
      ...input.gateway,
      api,
      baseUrl: normalizedEndpoint(input.gateway.baseUrl, api),
      ...(apiKey ? { apiKey } : {}),
    };
    const saved = ModelInputSchema.parse({ ...input, gateway });
    const temporary = join(home, `.config.${randomUUID()}.tmp`);
    await writeFile(temporary, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, path);
    file = saved;
    return providerConfiguration(saved);
  }

  return {
    keyFor,
    /** Current stored input when backed by file or environment. */
    currentInput(): ModelInput | undefined {
      const current = effective();
      return typeof current === 'string' ? undefined : current;
    },
    /** Every key the effective configuration holds, saved or from the environment, for redaction inside the core. */
    keys(): string[] {
      const current = effective();
      if (typeof current === 'string') return [];
      const key = current.gateway.apiKey?.trim();
      return key ? [key] : [];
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
      const { apiKey, ...gateway } = current.gateway;
      return {
        gateway: {
          ...gateway,
          api: gateway.api ?? 'openai-completions',
          configured,
          hasKey: Boolean(apiKey?.trim()),
        },
        defaultModel: current.defaultModel,
        compaction: current.compaction,
        ...(current.slots ? { slots: current.slots } : {}),
        ...(current.embedding ? { embedding: current.embedding } : {}),
        configured,
      };
    },
    save(input: ModelInput) {
      const next = queue.then(() => persist(input));
      queue = next.then(() => {}, () => {});
      return next;
    },
    saveIfCurrent(expected: ModelInput, input: ModelInput) {
      const next = queue.then(() => (effective() === expected ? persist(input) : undefined));
      queue = next.then(() => {}, () => {});
      return next;
    },
  };
}
