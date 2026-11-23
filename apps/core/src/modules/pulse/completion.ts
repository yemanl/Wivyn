import { modelAliases } from './model-aliases.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { Rejection } from '../../runtime/mind.js';
import type { CompletionRequest } from '../models/index.js';
import { CompletionHttpError, CompletionLengthError } from '../../runtime/completion-errors.js';

// WIVYN-198: (19.442456 s first text + 6,000 / 55.496313 visible tokens/s) × 1.5, rounded up.
export const MIND_TIMEOUT_MS = 192000;

const completionViews = new WeakMap<
  CompletionRequest,
  { input: string; restore: (output: string) => string }
>();
export function mindCompletionView(request: CompletionRequest) {
  return completionViews.get(request);
}
export function prepareMindCompletion(request: CompletionRequest) {
  const aliases = modelAliases(request.input);
  const projected = { ...request, input: aliases.input, jsonObject: true };
  completionViews.set(projected, { input: request.input, restore: aliases.restore });
  return { projected, restore: aliases.restore };
}

export async function completeMind(
  ctx: ModuleContext,
  request: CompletionRequest,
): Promise<string | Rejection> {
  const { projected, restore } = prepareMindCompletion(request);
  try {
    for (let attempt = 0; ; attempt++) {
      const text = await ctx.use('models').complete(projected);
      if (text === undefined) throw new Error('mind_model_unavailable');
      try {
        JSON.parse(text);
        return restore(text);
      } catch {
        if (attempt === 1) return text;
        request.signal.throwIfAborted();
      }
    }
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof CompletionLengthError)
      return {
        op: { module: 'pulse', op: 'completion', id: 'output', before: null, after: null },
        reason: 'model_output_truncated',
      };
    if (error instanceof CompletionHttpError && error.permanent)
      return {
        op: { module: 'pulse', op: 'completion', id: 'http', before: null, after: null },
        reason: `model_http_rejected_${error.status}`,
      };
    throw error;
  }
}
