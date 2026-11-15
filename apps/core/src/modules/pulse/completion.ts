import type { ModuleContext } from '../../runtime/module.js';
import type { Rejection } from '../../runtime/mind.js';
import type { CompletionRequest } from '../models/index.js';
import { CompletionLengthError } from '../models/completion.js';

export const MIND_TIMEOUT_MS = 13000;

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
