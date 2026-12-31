import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  defaultThinkingLevel,
  inferModelCapabilities,
  ModuleError,
  resolveThinkingLevel,
  THINKING_LEVEL_ORDER,
  ThinkingLevelSchema,
  type GatewayDetect,
  type GatewayModel,
  type ModelProbeCode,
  type ModelProbeInput,
  type ProviderApi,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { normalizedEndpoint } from './configuration.js';
import { stripGoogleModelPrefix } from './google-adapter.js';

export class ModelProbeError extends ModuleError {
  constructor(override readonly code: ModelProbeCode) { super(code); }
}

const MAX_RESPONSE_BYTES = 524_288;
const MAX_DISCOVERED_MODELS = 256;
const MAX_DISCOVERED_JSON_BYTES = 240_000;
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';

const optionalPositiveInt = z.number().int().positive().optional().catch(undefined);

const openAiModelEntry = z.object({
  id: z.string().trim().min(1).max(200),
  display_name: z.string().trim().min(1).max(200).optional(),
  owned_by: z.string().trim().min(1).max(100).optional(),
  context_window: z.number().int().positive().optional(),
  context_length: z.number().int().positive().optional(),
  max_input_tokens: z.number().int().positive().optional(),
  max_output_tokens: z.number().int().positive().optional(),
  reasoning: z.boolean().optional(),
  reasoning_levels: z.array(z.string()).optional(),
  supported_reasoning_levels: z.array(z.object({ effort: z.string() })).optional(),
  modalities: z.object({
    input: z.array(z.string()).optional(),
  }).optional(),
  limit: z.object({
    context: optionalPositiveInt,
    output: optionalPositiveInt,
  }).optional().catch(undefined),
  capabilities: z.object({
    reasoning: z.union([
      z.boolean(),
      z.object({
        supported: z.boolean().optional().catch(undefined),
        effort: z.array(z.string()).optional().catch(undefined),
      }),
    ]).optional().catch(undefined),
  }).optional().catch(undefined),
});

const openAiModelList = z.object({
  data: z.array(openAiModelEntry).max(4096),
});

const googleModelList = z.object({
  models: z.array(z.object({
    name: z.string().trim().min(1).max(240),
    displayName: z.string().trim().min(1).max(200).optional(),
    inputTokenLimit: z.number().int().positive().optional(),
    outputTokenLimit: z.number().int().positive().optional(),
    thinking: z.boolean().optional(),
  })).max(4096).default([]),
  nextPageToken: z.string().trim().min(1).max(1024).optional(),
});

const openAiCompletion = z.object({
  choices: z.array(z.object({
    message: z.object({
      role: z.literal('assistant'),
      content: z.string().nullable().optional(),
      reasoning_content: z.string().nullable().optional(),
      reasoning: z.string().nullable().optional(),
    }).refine(msg => Boolean(msg.content?.trim() || msg.reasoning_content?.trim() || msg.reasoning?.trim())),
  })).min(1),
});

const openAiChunk = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullable().optional(),
      reasoning_content: z.string().nullable().optional(),
      reasoning: z.string().nullable().optional(),
    }),
    finish_reason: z.string().nullable().optional(),
  })),
});

const openAiResponseJson = z.object({
  id: z.string().min(1).optional(),
  status: z.enum(['completed', 'incomplete', 'in_progress']).optional(),
  output: z.array(z.object({ type: z.string().min(1) })).min(1),
});

const anthropicMessageJson = z.object({
  role: z.literal('assistant'),
  content: z.array(z.object({ type: z.string().min(1) })).min(1),
});

const googleGenerateJson = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.record(z.string(), z.unknown())).optional() }).optional(),
    finishReason: z.string().optional(),
  })).optional(),
  usageMetadata: z.object({
    totalTokenCount: z.number().nonnegative().optional(),
    thoughtsTokenCount: z.number().nonnegative().optional(),
    candidatesTokenCount: z.number().nonnegative().optional(),
  }).optional(),
}).refine(v => (v.candidates && v.candidates.length > 0) || Boolean(v.usageMetadata));

async function readBoundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new ModelProbeError('invalid_response');
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new ModelProbeError('invalid_response');
      parts.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(parts).toString('utf8');
}

function mapHttpStatusToProbeCode(status: number, operation: 'model_sync' | 'model_test'): ModelProbeCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 405 || status === 501) {
    return operation === 'model_sync' ? 'unsupported' : 'model';
  }
  if (status === 400) return 'model';
  return 'network';
}

function parseSseFrames(text: string): { events: { event?: string; data: string }[] } {
  const events: { event?: string; data: string }[] = [];
  let currentEvent: string | undefined;
  const currentData: string[] = [];

  const flush = () => {
    if (currentData.length === 0) {
      currentEvent = undefined;
      return;
    }
    const data = currentData.join('\n').trim();
    currentData.length = 0;
    const ev = currentEvent;
    currentEvent = undefined;
    if (data) events.push({ ...(ev ? { event: ev } : {}), data });
  };

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      currentData.push(line.slice(5).replace(/^ /, ''));
    }
  }
  flush();
  return { events };
}

function normalizeModelLimits(rawContext: number, rawMaxTokens: number) {
  const contextWindow = Math.max(4_096, rawContext);
  const maxTokens = Math.max(256, Math.min(rawMaxTokens, contextWindow - 1));
  return { contextWindow, maxTokens };
}

function normalizeReasoningLevels(
  rawLevels?: readonly string[],
  supportedLevels?: readonly { effort: string }[],
): ThinkingLevel[] | undefined {
  const source = rawLevels && rawLevels.length > 0
    ? rawLevels
    : supportedLevels?.map(item => item.effort);
  if (!source || source.length === 0) return undefined;
  const recognized = new Set<ThinkingLevel>();
  for (const raw of source) {
    const normalized = raw.trim().toLowerCase();
    const mapped = normalized === 'none' ? 'off' : normalized;
    const parsed = ThinkingLevelSchema.safeParse(mapped);
    if (parsed.success) recognized.add(parsed.data);
  }
  if (recognized.size === 0) return undefined;
  return THINKING_LEVEL_ORDER.filter(level => recognized.has(level));
}

function groupForModel(id: string, ownedBy?: string): string | undefined {
  const slash = id.indexOf('/');
  if (slash > 0) {
    const prefix = id.slice(0, slash).trim();
    if (prefix === 'auto') return 'auto';
    if (ownedBy?.trim()) return ownedBy.trim();
    return prefix;
  }
  return ownedBy?.trim() || undefined;
}

type DiscoveredModel = {
  id: string;
  label?: string;
  group?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  thinkingLevels?: ThinkingLevel[];
  images?: boolean;
};

function resolveDiscoveredModel(reported: DiscoveredModel, previous?: GatewayModel): GatewayModel {
  const inferred = inferModelCapabilities(reported.id);
  const rawContext = reported.contextWindow ?? previous?.contextWindow ?? inferred.contextWindow;
  const rawMaxTokens = reported.maxTokens ?? previous?.maxTokens ?? inferred.maxTokens;
  const { contextWindow, maxTokens } = normalizeModelLimits(rawContext, rawMaxTokens);
  const reasoning = reported.reasoning ?? previous?.reasoning ?? inferred.reasoning;
  const images = reported.images ?? previous?.images ?? inferred.images;
  const thinkingLevels = reasoning ? (reported.thinkingLevels ?? previous?.thinkingLevels) : undefined;
  const thinking = !reasoning
    ? undefined
    : previous?.thinking
      ? (reported.thinkingLevels
        ? resolveThinkingLevel(previous.thinking, reported.thinkingLevels)
        : previous.thinking)
      : defaultThinkingLevel(thinkingLevels);

  return {
    id: reported.id,
    ...(reported.label ? { label: reported.label } : {}),
    ...(reported.group ? { group: reported.group } : {}),
    contextWindow,
    maxTokens,
    reasoning,
    ...(thinking ? { thinking } : {}),
    ...(thinkingLevels ? { thinkingLevels } : {}),
    images,
  };
}

function toDiscoveredModel(entry: z.infer<typeof openAiModelEntry>): DiscoveredModel {
  const capability = entry.capabilities?.reasoning;
  const nestedReasoning = typeof capability === 'boolean' ? capability : capability?.supported;
  const nestedEfforts = capability && typeof capability === 'object' ? capability.effort : undefined;
  const thinkingLevels =
    normalizeReasoningLevels(entry.reasoning_levels, entry.supported_reasoning_levels) ??
    normalizeReasoningLevels(nestedEfforts);
  const reasoning =
    entry.reasoning ??
    nestedReasoning ??
    (thinkingLevels?.some(level => level !== 'off') ? true : undefined);
  const contextWindow = entry.context_window ?? entry.context_length ?? entry.limit?.context ?? entry.max_input_tokens;
  const maxTokens = entry.max_output_tokens ?? entry.limit?.output;
  const images = Array.isArray(entry.modalities?.input)
    ? entry.modalities.input.includes('image')
    : undefined;
  const label = entry.display_name && entry.display_name !== entry.id ? entry.display_name : undefined;
  const group = groupForModel(entry.id, entry.owned_by);

  return {
    id: entry.id,
    ...(label ? { label } : {}),
    ...(group ? { group } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(thinkingLevels ? { thinkingLevels } : {}),
    ...(images !== undefined ? { images } : {}),
  };
}

function collectBoundedModels(entries: Iterable<GatewayModel>): GatewayModel[] {
  const models: GatewayModel[] = [];
  const seen = new Set<string>();
  for (const model of entries) {
    if (!model.id || model.id.length > 200 || seen.has(model.id)) continue;
    if (models.length === MAX_DISCOVERED_MODELS || Buffer.byteLength(JSON.stringify([...models, model])) > MAX_DISCOVERED_JSON_BYTES) {
      break;
    }
    seen.add(model.id);
    models.push(model);
  }
  return models;
}

function headersForApi(api: ProviderApi, apiKey?: string): Record<string, string> {
  const key = apiKey?.trim();
  switch (api) {
    case 'anthropic-messages':
      return {
        ...(key ? { 'x-api-key': key } : {}),
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      };
    case 'google-generative-ai':
      return {
        ...(key ? { 'x-goog-api-key': key } : {}),
        'Content-Type': 'application/json',
      };
    case 'openai-responses':
    case 'openai-completions':
      return {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        'Content-Type': 'application/json',
      };
  }
}

async function syncGoogleModels(
  base: string,
  apiKey: string | undefined,
  signal: AbortSignal,
): Promise<DiscoveredModel[]> {
  const seenTokens = new Set<string>();
  const collected: DiscoveredModel[] = [];
  let pageToken: string | undefined;

  for (let page = 0; page < 8 && collected.length < MAX_DISCOVERED_MODELS; page++) {
    const url = new URL(`${base}/models`);
    url.searchParams.set('pageSize', '256');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: headersForApi('google-generative-ai', apiKey),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelProbeError(mapHttpStatusToProbeCode(response.status, 'model_sync'));
    }
    const parsed = googleModelList.parse(JSON.parse(await readBoundedText(response)));
    for (const entry of parsed.models) {
      const id = stripGoogleModelPrefix(entry.name);
      if (!id) continue;
      collected.push({
        id,
        ...(entry.displayName && entry.displayName !== id ? { label: entry.displayName } : {}),
        ...(entry.inputTokenLimit !== undefined ? { contextWindow: entry.inputTokenLimit } : {}),
        ...(entry.outputTokenLimit !== undefined ? { maxTokens: entry.outputTokenLimit } : {}),
        ...(entry.thinking !== undefined ? { reasoning: entry.thinking } : {}),
      });
    }
    if (!parsed.nextPageToken) break;
    if (seenTokens.has(parsed.nextPageToken)) throw new ModelProbeError('invalid_response');
    seenTokens.add(parsed.nextPageToken);
    pageToken = parsed.nextPageToken;
  }

  return collected;
}

/**
 * Detects a local Magpie gateway from `~/.config/magpie/gateway.json` (or `127.0.0.1:3425`) and checks if `/models`
 * responds. Returns `null` when no local Magpie config exists and the default port is unreachable.
 */
export async function detectLocalMagpieGateway(env: NodeJS.ProcessEnv = process.env): Promise<GatewayDetect | null> {
  let baseUrl: string | undefined;
  let hasConfig = false;
  const configDir = env.MAGPIE_CONFIG_DIR?.trim() || join(homedir(), '.config', 'magpie');
  try {
    const raw = JSON.parse(await readFile(join(configDir, 'gateway.json'), 'utf8')) as { addr?: unknown };
    if (typeof raw.addr === 'string' && raw.addr.trim()) {
      const addr = raw.addr.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
      baseUrl = `http://${addr}/v1`;
      hasConfig = true;
    }
  } catch {
    // Fall back to probing default Magpie port.
  }

  const target = baseUrl ?? DEFAULT_MAGPIE_BASE_URL;
  let running = false;
  try {
    const response = await fetch(`${target}/models`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(1_200),
    });
    running = response.ok;
    await response.body?.cancel();
  } catch {
    running = false;
  }

  if (!hasConfig && !running) return null;
  return { baseUrl: target, name: 'Magpie', running };
}

export async function probeModel(
  input: ModelProbeInput & { apiKey?: string | undefined },
  operation: 'model_sync' | 'model_test',
  timeout = 10_000,
  previousModels: readonly GatewayModel[] | (() => readonly GatewayModel[]) = [],
): Promise<GatewayModel[]> {
  const api: ProviderApi = input.api ?? 'openai-completions';
  const base = normalizedEndpoint(input.baseUrl, api);
  const signal = AbortSignal.timeout(timeout);

  try {
    if (operation === 'model_sync') {
      let discovered: DiscoveredModel[];
      if (api === 'google-generative-ai') {
        discovered = await syncGoogleModels(base, input.apiKey, signal);
      } else {
        const url = api === 'anthropic-messages' ? `${base}/v1/models` : `${base}/models`;
        const response = await fetch(url, {
          method: 'GET',
          redirect: 'error',
          signal,
          headers: headersForApi(api, input.apiKey),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new ModelProbeError(mapHttpStatusToProbeCode(response.status, 'model_sync'));
        }
        const parsed = openAiModelList.parse(JSON.parse(await readBoundedText(response)));
        discovered = parsed.data.map(toDiscoveredModel);
      }
      const previous = typeof previousModels === 'function' ? previousModels() : previousModels;
      const previousById = new Map(previous.map(model => [model.id, model]));
      return collectBoundedModels(discovered.map(model => resolveDiscoveredModel(model, previousById.get(model.id))));
    }

    // `model_test`
    let url: string;
    let body: Record<string, unknown>;
    switch (api) {
      case 'anthropic-messages':
        url = `${base}/v1/messages`;
        body = { model: input.modelId, max_tokens: 32, messages: [{ role: 'user', content: 'Reply OK.' }], stream: false };
        break;
      case 'openai-responses':
        url = `${base}/responses`;
        body = { model: input.modelId, input: 'Reply OK.', max_output_tokens: 32, stream: false };
        break;
      case 'google-generative-ai': {
        const id = encodeURIComponent(stripGoogleModelPrefix(input.modelId));
        url = `${base}/models/${id}:generateContent`;
        body = {
          contents: [{ role: 'user', parts: [{ text: 'Reply OK.' }] }],
          generationConfig: { maxOutputTokens: 32 },
        };
        break;
      }
      case 'openai-completions':
        url = `${base}/chat/completions`;
        body = { model: input.modelId, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 16, stream: false };
        break;
    }

    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: headersForApi(api, input.apiKey),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelProbeError(mapHttpStatusToProbeCode(response.status, 'model_test'));
    }

    const text = await readBoundedText(response);
    const isSse = response.headers.get('content-type')?.includes('text/event-stream');

    if (api === 'openai-completions') {
      if (isSse) {
        const { events } = parseSseFrames(text);
        let hasSignal = false;
        let finished = false;
        for (const frame of events) {
          if (frame.data === '[DONE]') {
            finished = true;
            continue;
          }
          const value = openAiChunk.parse(JSON.parse(frame.data));
          for (const choice of value.choices) {
            if ((choice.delta.content ?? '').trim() || (choice.delta.reasoning_content ?? '').trim() || (choice.delta.reasoning ?? '').trim()) {
              hasSignal = true;
            }
            if (choice.finish_reason) finished = true;
          }
        }
        if (!hasSignal || !finished) throw new ModelProbeError('invalid_response');
      } else {
        openAiCompletion.parse(JSON.parse(text));
      }
      return [];
    }

    if (api === 'openai-responses') {
      if (isSse) {
        const { events } = parseSseFrames(text);
        const completed = events.some(f => {
          if (f.data === '[DONE]') return false;
          const parsed = JSON.parse(f.data) as { type?: string };
          return parsed.type === 'response.completed' || parsed.type === 'response.incomplete';
        });
        if (!completed) throw new ModelProbeError('invalid_response');
      } else {
        openAiResponseJson.parse(JSON.parse(text));
      }
      return [];
    }

    if (api === 'anthropic-messages') {
      if (isSse) {
        const { events } = parseSseFrames(text);
        const stopped = events.some(f => {
          if (f.data === '[DONE]') return false;
          const parsed = JSON.parse(f.data) as { type?: string };
          return parsed.type === 'message_stop';
        });
        if (!stopped) throw new ModelProbeError('invalid_response');
      } else {
        anthropicMessageJson.parse(JSON.parse(text));
      }
      return [];
    }

    // `google-generative-ai`
    if (isSse) {
      const { events } = parseSseFrames(text);
      if (!events.length) throw new ModelProbeError('invalid_response');
      let valid = false;
      for (const frame of events) {
        if (frame.data === '[DONE]') continue;
        googleGenerateJson.parse(JSON.parse(frame.data));
        valid = true;
      }
      if (!valid) throw new ModelProbeError('invalid_response');
    } else {
      googleGenerateJson.parse(JSON.parse(text));
    }
    return [];
  } catch (error) {
    if (error instanceof ModelProbeError) throw error;
    if (signal.aborted) throw new ModelProbeError('timeout');
    throw new ModelProbeError(error instanceof SyntaxError || error instanceof z.ZodError ? 'invalid_response' : 'network');
  }
}
