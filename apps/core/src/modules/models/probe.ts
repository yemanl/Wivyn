import { z } from 'zod';
import { ModuleError, type ModelProbeCode, type ModelProbeInput } from '@wivyn/protocol';

export class ModelProbeError extends ModuleError {
  constructor(override readonly code: ModelProbeCode) { super(code); }
}
const modelList = z.object({ data: z.array(z.object({ id: z.string().trim().min(1).max(200) })).max(4096) });
const completion = z.object({ choices: z.array(z.object({ message: z.object({ role: z.literal('assistant'), content: z.string().trim().min(1) }) })).min(1) });
const chunk = z.object({ choices: z.array(z.object({ delta: z.object({ content: z.string().optional() }), finish_reason: z.string().nullable().optional() })) });

export async function probeModel(input: ModelProbeInput & { apiKey: string }, operation: 'model_discover' | 'model_test', timeout = 10_000): Promise<string[]> {
  const signal = AbortSignal.timeout(timeout);
  try {
    const url = input.baseUrl.replace(/\/+$/, '') + '/' + (operation === 'model_discover' ? 'models' : 'chat/completions');
    const response = await fetch(url, {
      method: operation === 'model_discover' ? 'GET' : 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + input.apiKey, 'Content-Type': 'application/json' },
      ...(operation === 'model_test' ? { body: JSON.stringify({ model: input.modelId, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 16, stream: false }) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ModelProbeError(response.status === 401 || response.status === 403 ? 'auth' : response.status === 404 || response.status === 405 || response.status === 501 ? operation === 'model_discover' ? 'unsupported' : 'model' : response.status === 400 ? 'model' : 'network');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ModelProbeError('invalid_response');
    const parts: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; if (size > 262_144) throw new ModelProbeError('invalid_response'); parts.push(part.value); }
    } finally { await reader.cancel().catch(() => {}); }
    const text = Buffer.concat(parts).toString('utf8');
    if (operation === 'model_discover') {
      const models: string[] = [];
      for (const id of new Set(modelList.parse(JSON.parse(text)).data.map(item => item.id))) {
        if (models.length === 256 || Buffer.byteLength(JSON.stringify([...models, id])) > 60_000) break;
        models.push(id);
      }
      return models;
    }
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      let content = ''; let finished = false;
      const currentData: string[] = [];
      const flush = () => {
        if (currentData.length === 0) return;
        const data = currentData.join('\n').trim();
        currentData.length = 0;
        if (!data) return;
        if (data === '[DONE]') { finished = true; return; }
        const value = chunk.parse(JSON.parse(data));
        for (const choice of value.choices) { content += choice.delta.content ?? ''; if (choice.finish_reason) finished = true; }
      };
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) { flush(); continue; }
        if (!line.startsWith('data:')) continue;
        currentData.push(line.slice(5).replace(/^ /, ''));
      }
      flush();
      if (!content.trim() || !finished) throw new ModelProbeError('invalid_response');
    } else completion.parse(JSON.parse(text));
    return [];
  } catch (error) {
    if (error instanceof ModelProbeError) throw error;
    if (signal.aborted) throw new ModelProbeError('timeout');
    throw new ModelProbeError(error instanceof SyntaxError || error instanceof z.ZodError ? 'invalid_response' : 'network');
  }
}
