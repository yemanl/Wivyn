import type { ModuleContext } from '../../runtime/module.js';
import type { Rejection } from '../../runtime/mind.js';
import type { CompletionRequest } from '../models/index.js';
import { CompletionLengthError } from '../models/completion.js';

// WIVYN-192: max(30 s, 20,415.319 ms heavy-call maximum × 1.5), rounded up to seconds.
export const MIND_TIMEOUT_MS = 31000;

export async function completeMind(ctx: ModuleContext, request: CompletionRequest): Promise<string | Rejection> {
  try {
    const text = await ctx.use('models').complete(request);
    if (text === undefined) throw new Error('mind_model_unavailable');
    return text;
  } catch (error) {
    if (!(error instanceof CompletionLengthError)) throw error;
    request.signal.throwIfAborted();
    return { op: { module: 'pulse', op: 'completion', id: 'output', before: null, after: null }, reason: 'model_output_truncated' };
  }
}
