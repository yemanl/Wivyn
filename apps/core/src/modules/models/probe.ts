import { z } from 'zod';
import { ModuleError, type ModelProbeCode, type ModelProbeInput, type ProviderApi } from '@wivyn/protocol';
import { normalizedEndpoint } from './configuration.js';
import { stripGoogleModelPrefix } from './google-adapter.js';

export class ModelProbeError extends ModuleError {
  constructor(override readonly code: ModelProbeCode) { super(code); }
}

const MAX_RESPONSE_BYTES = 262_144;
const MAX_DISCOVERED_MODELS = 256;
const MAX_DISCOVERED_JSON_BYTES = 60_000;
const ANTHROPIC_VERSION = '2023-06-01';

const openAiModelList = z.object({
  data: z.array(z.object({ id: z.string().trim().min(1).max(200) })).max(4096),
});

const googleModelList = z.object({
  models: z.array(z.object({ name: z.string().trim().min(1).max(240) })).max(4096).default([]),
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

function mapHttpStatusToProbeCode(status: number, operation: 'model_discover' | 'model_test'): ModelProbeCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404 || status === 405 || status === 501) {
    return operation === 'model_discover' ? 'unsupported' : 'model';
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

function collectBoundedIds(ids: Iterable<string>): string[] {
  const models: string[] = [];
  for (const rawId of ids) {
    const id = rawId.trim();
    if (!id || id.length > 200 || models.includes(id)) continue;
    if (models.length === MAX_DISCOVERED_MODELS || Buffer.byteLength(JSON.stringify([...models, id])) > MAX_DISCOVERED_JSON_BYTES) {
      break;
    }
    models.push(id);
  }
  return models;
}

function headersForApi(api: ProviderApi, apiKey: string): Record<string, string> {
  switch (api) {
    case 'anthropic-messages':
      return {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      };
    case 'google-generative-ai':
      return {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      };
    case 'openai-responses':
    case 'openai-completions':
      return {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
      };
  }
}

async function discoverGoogleModels(base: string, apiKey: string, signal: AbortSignal): Promise<string[]> {
  const seenTokens = new Set<string>();
  const collected: string[] = [];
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
      throw new ModelProbeError(mapHttpStatusToProbeCode(response.status, 'model_discover'));
    }
    const parsed = googleModelList.parse(JSON.parse(await readBoundedText(response)));
    for (const entry of parsed.models) {
      const stripped = stripGoogleModelPrefix(entry.name);
      if (stripped) collected.push(stripped);
    }
    if (!parsed.nextPageToken) break;
    if (seenTokens.has(parsed.nextPageToken)) throw new ModelProbeError('invalid_response');
    seenTokens.add(parsed.nextPageToken);
    pageToken = parsed.nextPageToken;
  }

  return collectBoundedIds(collected);
}

export async function probeModel(
  input: ModelProbeInput & { apiKey: string },
  operation: 'model_discover' | 'model_test',
  timeout = 10_000,
): Promise<string[]> {
  const api: ProviderApi = input.api ?? 'openai-completions';
  const base = normalizedEndpoint(input.baseUrl, api);
  const signal = AbortSignal.timeout(timeout);

  try {
    if (operation === 'model_discover') {
      if (api === 'google-generative-ai') {
        return await discoverGoogleModels(base, input.apiKey, signal);
      }
      const url = api === 'anthropic-messages' ? `${base}/v1/models` : `${base}/models`;
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: headersForApi(api, input.apiKey),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ModelProbeError(mapHttpStatusToProbeCode(response.status, 'model_discover'));
      }
      const parsed = openAiModelList.parse(JSON.parse(await readBoundedText(response)));
      return collectBoundedIds(parsed.data.map(item => item.id));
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
