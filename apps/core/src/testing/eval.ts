export { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import {
  ProviderApiSchema,
  TASK_TOOL,
  TaskDetailsSchema,
  type ProviderApi,
  type TranscriptItem,
} from '@wivyn/protocol';
import { BUILT_IN_MODULE_NAMES, REQUIRED_EVAL_MODULES } from '../modules/index.js';

export type EvalModelConfig = {
  baseUrl: URL;
  id: string;
  key: string;
  api: ProviderApi;
};

export type MeteredUsage = {
  inputTokens: number;
  outputTokens: number;
};

export function parseEvalModelEnv(env: NodeJS.ProcessEnv, cliApi?: string): EvalModelConfig {
  if (env.WIVYN_MODEL_ENABLED === '0') {
    throw new Error(
      'WIVYN_MODEL_ENABLED is 0; set WIVYN_MODEL_ENABLED=1 (or unset it) to run the evaluation.',
    );
  }
  const base = env.WIVYN_MODEL_BASE_URL?.trim();
  const id = env.WIVYN_MODEL_ID?.trim();
  const key = env.WIVYN_MODEL_API_KEY?.trim();
  if (!base || !id || !key) {
    throw new Error(
      'Set WIVYN_MODEL_BASE_URL, WIVYN_MODEL_ID and WIVYN_MODEL_API_KEY (and optionally WIVYN_MODEL_API) to run the evaluation.',
    );
  }
  const rawApi = cliApi?.trim() || env.WIVYN_MODEL_API?.trim() || 'openai-completions';
  const parsedApi = ProviderApiSchema.safeParse(rawApi);
  if (!parsedApi.success) {
    throw new Error(
      `Invalid model protocol "${rawApi}". Expected one of: ${ProviderApiSchema.options.join(', ')}.`,
    );
  }
  return { baseUrl: new URL(base), id, key, api: parsedApi.data };
}

export function validateOffModules(rawOff?: string): string[] {
  const valid = new Set<string>(BUILT_IN_MODULE_NAMES);
  const required = new Set<string>(REQUIRED_EVAL_MODULES);
  const requested =
    rawOff
      ?.split(',')
      .map(name => name.trim())
      .filter(Boolean) ?? [];
  const unknown = requested.filter(name => !valid.has(name));
  if (unknown.length) {
    throw new Error(
      `Unknown module(s) in --off: ${unknown.join(', ')}. Valid modules: ${BUILT_IN_MODULE_NAMES.join(', ')}.`,
    );
  }
  const blocked = requested.filter(name => required.has(name));
  if (blocked.length) {
    throw new Error(`Cannot disable required eval module(s) in --off: ${blocked.join(', ')}.`);
  }
  return [...new Set(['title', ...requested])];
}

export function isMeteredRequest(
  method: string | undefined,
  rawUrl: string | undefined,
  api: ProviderApi,
): boolean {
  if (method !== 'POST') return false;
  const pathname = new URL(rawUrl ?? '/', 'http://meter').pathname;
  switch (api) {
    case 'openai-completions':
      return pathname.endsWith('/chat/completions');
    case 'openai-responses':
      return pathname.endsWith('/responses');
    case 'anthropic-messages':
      return pathname.endsWith('/v1/messages') || pathname.endsWith('/messages');
    case 'google-generative-ai':
      return /\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(pathname);
  }
}

function payloadsOf(text: string): Record<string, unknown>[] {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? [parsed as Record<string, unknown>]
        : [];
    } catch {
      return [];
    }
  }
  const out: Record<string, unknown>[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        out.push(parsed as Record<string, unknown>);
    } catch {
      // Partial chunk or non-JSON SSE payload
    }
  }
  return out;
}

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const obj = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Extracts token usage from a plain JSON or SSE response body for any supported provider protocol.
 */
export function usageOf(text: string, api: ProviderApi): MeteredUsage | undefined {
  const payloads = payloadsOf(text);
  if (api === 'openai-completions') {
    let found: MeteredUsage | undefined;
    for (const payload of payloads) {
      const usage = obj(payload.usage);
      const inputTokens = num(usage?.prompt_tokens);
      const outputTokens = num(usage?.completion_tokens);
      if (inputTokens !== undefined && outputTokens !== undefined) found = { inputTokens, outputTokens };
    }
    return found;
  }

  if (api === 'openai-responses') {
    let found: MeteredUsage | undefined;
    for (const payload of payloads) {
      const usage = obj(obj(payload.response)?.usage) ?? obj(payload.usage);
      const inputTokens = num(usage?.input_tokens);
      const outputTokens = num(usage?.output_tokens);
      if (inputTokens !== undefined && outputTokens !== undefined) found = { inputTokens, outputTokens };
    }
    return found;
  }

  if (api === 'anthropic-messages') {
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    for (const payload of payloads) {
      const startUsage = obj(obj(payload.message)?.usage);
      if (startUsage) {
        const baseInput = num(startUsage.input_tokens);
        if (baseInput !== undefined) {
          inputTokens =
            baseInput +
            (num(startUsage.cache_read_input_tokens) ?? 0) +
            (num(startUsage.cache_creation_input_tokens) ?? 0);
        }
        const startOutput = num(startUsage.output_tokens);
        if (startOutput !== undefined) outputTokens = startOutput;
      }
      const usage = obj(payload.usage);
      if (usage) {
        const baseInput = num(usage.input_tokens);
        if (baseInput !== undefined) {
          inputTokens =
            baseInput +
            (num(usage.cache_read_input_tokens) ?? 0) +
            (num(usage.cache_creation_input_tokens) ?? 0);
        }
        const out = num(usage.output_tokens);
        if (out !== undefined) outputTokens = out;
      }
    }
    return inputTokens !== undefined && outputTokens !== undefined
      ? { inputTokens, outputTokens }
      : undefined;
  }

  let found: MeteredUsage | undefined;
  for (const payload of payloads) {
    const meta = obj(payload.usageMetadata);
    const inputTokens = num(meta?.promptTokenCount);
    if (inputTokens === undefined) continue;
    const candidates = num(meta?.candidatesTokenCount) ?? 0;
    const thoughts = num(meta?.thoughtsTokenCount) ?? 0;
    if (num(meta?.candidatesTokenCount) !== undefined || num(meta?.thoughtsTokenCount) !== undefined) {
      found = { inputTokens, outputTokens: candidates + thoughts };
    }
  }
  return found;
}

export async function collectTaskMetrics(
  rootItems: readonly TranscriptItem[],
  readTranscript: (conversationId: string) => Promise<readonly TranscriptItem[]>,
): Promise<{ taskCalls: number; subagentToolCalls: number }> {
  const taskItems = rootItems.filter(item => item.type === 'tool' && item.name === TASK_TOOL);
  let subagentToolCalls = 0;
  const seen = new Set<string>();
  for (const item of taskItems) {
    if (item.type !== 'tool') continue;
    const parsed = TaskDetailsSchema.safeParse(item.details);
    if (!parsed.success) continue;
    const childIds = parsed.data.tasks?.length
      ? parsed.data.tasks.map(t => t.conversationId)
      : parsed.data.conversationId
        ? [parsed.data.conversationId]
        : [];
    for (const childId of childIds) {
      if (seen.has(childId)) continue;
      seen.add(childId);
      try {
        const childItems = await readTranscript(childId);
        subagentToolCalls += childItems.filter(child => child.type === 'tool').length;
      } catch {
        // Child conversation may not have been persisted if task aborted early.
      }
    }
  }
  return { taskCalls: taskItems.length, subagentToolCalls };
}
