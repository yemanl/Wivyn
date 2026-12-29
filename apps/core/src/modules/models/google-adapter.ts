import { systemNow } from '../../runtime/clock.js';
import { composeGoogleContents } from '../../runtime/internal-context.js';
import { observeCompletionResponse } from './completion.js';
import type { Api, AssistantMessage, Model, ProviderStreams, SimpleStreamOptions, StreamOptions, ThinkingContent, TextContent, ToolCall, ToolChoice, TranscriptContext } from '@earendil-works/pi-ai';
import {
  convertMessages,
  convertTools,
  getDisabledGoogleThinkingConfig,
  isThinkingPart,
  mapStopReason,
  resolveGoogleFunctionCallingMode,
  resolveGoogleThinkingLevel,
  retainThoughtSignature,
  supportsGoogleStrictToolSampling,
  toGoogleSdkThinkingLevel,
  toGoogleThinkingLevel,
  usesGoogleThinkingLevel,
  type GoogleApiThinkingLevel,
  type ResolvedGoogleThinkingLevel,
} from '@earendil-works/pi-ai/api/google-shared';
import { buildBaseOptions } from '@earendil-works/pi-ai/api/simple-options';
import { calculateCost, clampThinkingLevel } from '@earendil-works/pi-ai/models';
import { formatProviderError, normalizeProviderError } from '@earendil-works/pi-ai/utils/error-body';
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import { sanitizeSurrogates } from '@earendil-works/pi-ai/utils/sanitize-unicode';
import { getSystemMessageText } from '@earendil-works/pi-ai/utils/text';
import { collapseSystemMessages, getCurrentTools, getInitialSystemMessage } from '@earendil-works/pi-ai/utils/transcript';

type GoogleThinkingOptions = {
  enabled: boolean;
  level?: GoogleApiThinkingLevel;
  budgetTokens?: number;
};

type GoogleStreamOptions = StreamOptions & {
  thinking?: GoogleThinkingOptions | undefined;
  toolChoice?: ToolChoice | undefined;
};

type GoogleChunkPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
};

type GoogleChunk = {
  responseId?: string;
  candidates?: {
    content?: { parts?: GoogleChunkPart[] };
    finishReason?: Parameters<typeof mapStopReason>[0];
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
    totalTokenCount?: number;
  };
};

let googleToolCallCounter = 0;

/**
 * Ensures a Google Generative Language base URL carries an API version segment (`/v1beta` by default when bare host),
 * while preserving explicit `/v1beta`, `/v1` or custom gateway prefixes.
 */
export function normalizeGoogleBaseUrl(rawBaseUrl: string): string {
  const url = new URL(rawBaseUrl);
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  if (!trimmedPath) {
    url.pathname = '/v1beta';
  } else {
    url.pathname = trimmedPath;
  }
  return url.href.replace(/\/+$/, '');
}

export function stripGoogleModelPrefix(modelId: string): string {
  return modelId.trim().replace(/^models\//, '');
}

export async function redirectSafeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, { ...init, redirect: 'error' });
    observeCompletionResponse(response.status);
    return response;
  } catch (error) {
    const causeMsg = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
    if (error instanceof TypeError && /redirect/i.test(`${error.message} ${causeMsg}`)) {
      observeCompletionResponse(400);
      throw Object.assign(new Error('HTTP redirect refused (status 400)'), { status: 400 });
    }
    throw error;
  }
}

function getGoogleBudget(
  model: Model<'google-generative-ai'>,
  level: ResolvedGoogleThinkingLevel,
  customBudgets?: Partial<Record<ResolvedGoogleThinkingLevel, number>>,
): number {
  if (customBudgets?.[level] !== undefined) return customBudgets[level]!;
  if (model.id.includes('2.5-pro')) {
    const budgets: Record<ResolvedGoogleThinkingLevel, number> = { minimal: 128, low: 2048, medium: 8192, high: 32768, xhigh: 32768 };
    return budgets[level];
  }
  if (model.id.includes('2.5-flash-lite')) {
    const budgets: Record<ResolvedGoogleThinkingLevel, number> = { minimal: 512, low: 2048, medium: 8192, high: 24576, xhigh: 24576 };
    return budgets[level];
  }
  if (model.id.includes('2.5-flash')) {
    const budgets: Record<ResolvedGoogleThinkingLevel, number> = { minimal: 128, low: 2048, medium: 8192, high: 24576, xhigh: 24576 };
    return budgets[level];
  }
  return -1;
}

export function buildGoogleRequestBody(
  model: Model<'google-generative-ai'>,
  context: TranscriptContext,
  options: GoogleStreamOptions = {},
): Record<string, unknown> {
  const rawContents = convertMessages(model, context);
  const contents = composeGoogleContents(rawContents, context.messages);
  const initialSystem = getInitialSystemMessage(context.messages);
  const currentTools = getCurrentTools(context.messages);
  const supportsStrict = supportsGoogleStrictToolSampling(model);
  const functionCallingMode = currentTools.length > 0
    ? resolveGoogleFunctionCallingMode(currentTools, options.toolChoice, supportsStrict)
    : undefined;
  const systemText = initialSystem ? getSystemMessageText(initialSystem) : '';

  const generationConfig: Record<string, unknown> = {};
  if (options.temperature !== undefined) generationConfig.temperature = options.temperature;
  if (options.maxTokens !== undefined) generationConfig.maxOutputTokens = options.maxTokens;

  if (options.thinking?.enabled && model.reasoning) {
    const thinkingConfig: Record<string, unknown> = { includeThoughts: true };
    if (options.thinking.level !== undefined) {
      thinkingConfig.thinkingLevel = toGoogleSdkThinkingLevel(options.thinking.level);
    } else if (options.thinking.budgetTokens !== undefined) {
      thinkingConfig.thinkingBudget = options.thinking.budgetTokens;
    }
    generationConfig.thinkingConfig = thinkingConfig;
  } else if (model.reasoning && options.thinking && !options.thinking.enabled) {
    generationConfig.thinkingConfig = getDisabledGoogleThinkingConfig(model);
  }

  // Convert SDK `parametersJsonSchema` into raw REST `parameters` / `parametersJsonSchema` accepted by Gemini v1beta REST.
  const rawTools = currentTools.length > 0 ? convertTools(currentTools, false, supportsStrict) : undefined;

  return {
    contents,
    ...(systemText ? { systemInstruction: { parts: [{ text: sanitizeSurrogates(systemText) }] } } : {}),
    ...(rawTools ? { tools: rawTools } : {}),
    ...(functionCallingMode !== undefined ? { toolConfig: { functionCallingConfig: { mode: functionCallingMode } } } : {}),
    ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
  };
}

async function* iterateSseJsonChunks(response: Response): AsyncGenerator<GoogleChunk> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const dataLines: string[] = [];

  const flushEvent = (): GoogleChunk | null => {
    if (!dataLines.length) return null;
    const payload = dataLines.join('\n').trim();
    dataLines.length = 0;
    if (!payload || payload === '[DONE]') return null;
    return JSON.parse(payload) as GoogleChunk;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx >= 0) {
        const rawLine = buffer.slice(0, newlineIdx).replace(/\r$/, '');
        buffer = buffer.slice(newlineIdx + 1);
        if (!rawLine.trim()) {
          const parsed = flushEvent();
          if (parsed) yield parsed;
        } else if (rawLine.startsWith('data:')) {
          dataLines.push(rawLine.slice(5).replace(/^ /, ''));
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    for (const tailLine of buffer.split(/\r?\n/)) {
      if (!tailLine.trim()) {
        const parsed = flushEvent();
        if (parsed) yield parsed;
      } else if (tailLine.startsWith('data:')) {
        dataLines.push(tailLine.slice(5).replace(/^ /, ''));
      }
    }
    const trailing = flushEvent();
    if (trailing) yield trailing;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Redirect-safe `google-generative-ai` adapter (`redirect: 'error'`, WIVYN-108).
 * `@earendil-works/pi-ai@1.4.0`'s built-in Google SDK wrapper rejects custom `fetch` and does not set `redirect: 'error'`;
 * this adapter reuses `pi-ai/api/google-shared` message, tool and signature conversion over direct `redirect: 'error'` SSE.
 */
export function googleGenerativeAiRedirectSafeApi(now: () => number = systemNow): ProviderStreams {
  const stream = (
    rawModel: Model<Api>,
    context: TranscriptContext,
    options?: GoogleStreamOptions,
  ) => {
    const model = rawModel as Model<'google-generative-ai'>;
    const eventStream = new AssistantMessageEventStream();
    const normalizedContext = collapseSystemMessages(context);

    void (async () => {
      const output: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: 'google-generative-ai',
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'pending',
        timestamp: now(),
      };

      try {
        if (options?.signal?.aborted) throw new Error('Request was aborted');
        const apiKey = options?.apiKey;
        if (!apiKey) throw new Error(`No API key for provider: ${model.provider}`);

        const baseUrl = normalizeGoogleBaseUrl(model.baseUrl || 'https://generativelanguage.googleapis.com/v1beta');
        const modelPathId = encodeURIComponent(stripGoogleModelPrefix(model.id));
        const endpoint = `${baseUrl}/models/${modelPathId}:streamGenerateContent?alt=sse`;

        let bodyPayload: unknown = buildGoogleRequestBody(model, normalizedContext, options);
        const nextPayload = await options?.onPayload?.(bodyPayload, model);
        if (nextPayload !== undefined) bodyPayload = nextPayload;

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'x-goog-api-key': apiKey,
          ...(model.headers ?? {}),
          ...(options?.headers ?? {}),
        };

        const fetchImpl = options?.fetch ?? redirectSafeFetch;
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: JSON.stringify(bodyPayload),
          ...(options?.signal ? { signal: options.signal } : {}),
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          const httpErr = Object.assign(new Error(`Google Generative AI HTTP ${response.status}: ${errText.slice(0, 500)}`), {
            status: response.status,
          });
          throw httpErr;
        }

        eventStream.push({ type: 'start', partial: output });
        let currentBlock: ThinkingContent | TextContent | null = null;
        const blocks = output.content;
        const blockIndex = () => blocks.length - 1;

        const closeOpenBlock = () => {
          if (!currentBlock) return;
          if (currentBlock.type === 'text') {
            eventStream.push({ type: 'text_end', contentIndex: blockIndex(), content: currentBlock.text, partial: output });
          } else {
            eventStream.push({ type: 'thinking_end', contentIndex: blockIndex(), content: currentBlock.thinking, partial: output });
          }
          currentBlock = null;
        };

        const isSse = response.headers.get('content-type')?.includes('text/event-stream');
        const chunks: AsyncIterable<GoogleChunk> = isSse
          ? iterateSseJsonChunks(response)
          : (async function* () {
              const parsed = JSON.parse(await response.text()) as GoogleChunk | GoogleChunk[];
              if (Array.isArray(parsed)) {
                for (const item of parsed) yield item;
              } else {
                yield parsed;
              }
            })();

        for await (const chunk of chunks) {
          await options?.onProviderStreamEvent?.(chunk, model);
          if (chunk.responseId && !output.responseId) output.responseId = chunk.responseId;
          const candidate = chunk.candidates?.[0];
          if (candidate?.content?.parts) {
            for (const part of candidate.content.parts) {
              if (part.text !== undefined) {
                const thinkingPart = isThinkingPart(part);
                if (!currentBlock || (thinkingPart && currentBlock.type !== 'thinking') || (!thinkingPart && currentBlock.type !== 'text')) {
                  closeOpenBlock();
                  if (thinkingPart) {
                    currentBlock = { type: 'thinking', thinking: '' };
                    blocks.push(currentBlock);
                    eventStream.push({ type: 'thinking_start', contentIndex: blockIndex(), partial: output });
                  } else {
                    currentBlock = { type: 'text', text: '' };
                    blocks.push(currentBlock);
                    eventStream.push({ type: 'text_start', contentIndex: blockIndex(), partial: output });
                  }
                }
                if (currentBlock.type === 'thinking') {
                  currentBlock.thinking += part.text;
                  const sig = retainThoughtSignature(currentBlock.thinkingSignature, part.thoughtSignature);
                  if (sig !== undefined) currentBlock.thinkingSignature = sig;
                  eventStream.push({ type: 'thinking_delta', contentIndex: blockIndex(), delta: part.text, partial: output });
                } else {
                  currentBlock.text += part.text;
                  const sig = retainThoughtSignature(currentBlock.textSignature, part.thoughtSignature);
                  if (sig !== undefined) currentBlock.textSignature = sig;
                  eventStream.push({ type: 'text_delta', contentIndex: blockIndex(), delta: part.text, partial: output });
                }
              }

              if (part.functionCall) {
                closeOpenBlock();
                const providedId = part.functionCall.id;
                const needsNewId = !providedId || blocks.some(b => b.type === 'toolCall' && b.id === providedId);
                const toolCallId = needsNewId
                  ? `${part.functionCall.name || 'call'}_${now()}_${++googleToolCallCounter}`
                  : providedId;
                const toolCall: ToolCall = {
                  type: 'toolCall',
                  id: toolCallId,
                  name: part.functionCall.name || '',
                  arguments: (part.functionCall.args ?? {}) as ToolCall['arguments'],
                  ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
                };
                blocks.push(toolCall);
                eventStream.push({ type: 'toolcall_start', contentIndex: blockIndex(), partial: output });
                eventStream.push({ type: 'toolcall_delta', contentIndex: blockIndex(), delta: JSON.stringify(toolCall.arguments), partial: output });
                eventStream.push({ type: 'toolcall_end', contentIndex: blockIndex(), toolCall, partial: output });
              }
            }
          }

          if (candidate?.finishReason) {
            output.rawStopReason = candidate.finishReason;
            output.stopReason = mapStopReason(candidate.finishReason);
            if (blocks.some(b => b.type === 'toolCall') && output.stopReason === 'stop') {
              output.stopReason = 'toolUse';
            }
          }

          if (chunk.usageMetadata) {
            const promptTokens = chunk.usageMetadata.promptTokenCount || 0;
            const cachedTokens = chunk.usageMetadata.cachedContentTokenCount || 0;
            const candidatesTokens = chunk.usageMetadata.candidatesTokenCount || 0;
            const thoughtTokens = chunk.usageMetadata.thoughtsTokenCount || 0;
            output.usage = {
              input: Math.max(0, promptTokens - cachedTokens),
              output: candidatesTokens + thoughtTokens,
              cacheRead: cachedTokens,
              cacheWrite: 0,
              reasoning: thoughtTokens,
              totalTokens: chunk.usageMetadata.totalTokenCount || (promptTokens + candidatesTokens + thoughtTokens),
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            };
            calculateCost(model, output.usage);
          }
        }

        closeOpenBlock();

        if (options?.signal?.aborted) throw new Error('Request was aborted');
        if (output.stopReason === 'pending') throw new Error('Google stream ended without a finish reason');
        if (output.stopReason === 'aborted' || output.stopReason === 'error') {
          throw new Error(output.rawStopReason ? `Provider stopped with: ${output.rawStopReason}` : 'Provider failed');
        }
        eventStream.push({ type: 'done', reason: output.stopReason, message: output });
        eventStream.end();
      } catch (error) {
        output.stopReason = options?.signal?.aborted ? 'aborted' : 'error';
        output.errorMessage = formatProviderError(normalizeProviderError(error));
        eventStream.push({ type: 'error', reason: output.stopReason, error: output });
        eventStream.end();
      }
    })();

    return eventStream;
  };

  const streamSimple = (
    rawModel: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) => {
    const model = rawModel as Model<'google-generative-ai'>;
    const apiKey = options?.apiKey;
    if (!apiKey) throw new Error(`No API key for provider: ${model.provider}`);
    const base = {
      ...buildBaseOptions(model, context, options, apiKey),
      toolChoice: options?.toolChoice,
    };
    if (!options?.reasoning) {
      return stream(model, context, { ...base, thinking: { enabled: false } });
    }
    const clamped = clampThinkingLevel(model, options.reasoning);
    if (clamped === 'off') {
      return stream(model, context, { ...base, thinking: { enabled: false } });
    }
    const resolvedLevel = resolveGoogleThinkingLevel(model, clamped);
    if (usesGoogleThinkingLevel(model)) {
      return stream(model, context, {
        ...base,
        thinking: { enabled: true, level: toGoogleThinkingLevel(resolvedLevel) },
      });
    }
    return stream(model, context, {
      ...base,
      thinking: { enabled: true, budgetTokens: getGoogleBudget(model, resolvedLevel, options.thinkingBudgets) },
    });
  };

  return {
    stream: stream as ProviderStreams['stream'],
    streamSimple: streamSimple as ProviderStreams['streamSimple'],
  };
}
