import { AsyncLocalStorage } from 'node:async_hooks';
import type { EntryRecord } from '@earendil-works/pi-durable';

/** Why a length-stopped assistant entry could not finish normally. */
export type TruncationKind = 'text' | 'tool_call';

/**
 * Classifies a durable `pi.assistant` entry that stopped at the model output token limit (`stopReason === 'length'`).
 * Distinguishes plain text truncation from an incomplete tool call (which Pi Durable never executes).
 */
export function assistantTruncation(entry: EntryRecord | undefined): TruncationKind | undefined {
  if (!entry || entry.kind !== 'pi.assistant' || !entry.model) return undefined;
  for (let i = entry.model.length - 1; i >= 0; i--) {
    const msg = entry.model[i]!;
    if (msg.role !== 'assistant') continue;
    if (msg.stopReason !== 'length') return undefined;
    const blocks = msg.content as readonly { type?: string }[];
    return blocks.some(block => block.type === 'toolCall') ? 'tool_call' : 'text';
  }
  return undefined;
}

export class CompletionTimeoutError extends Error {
  constructor() {
    super('model_completion_timeout');
    this.name = 'CompletionTimeoutError';
  }
}

export class CompletionWhitespaceError extends Error {
  constructor() {
    super('model_trailing_whitespace');
    this.name = 'CompletionWhitespaceError';
  }
}

export class CompletionLengthError extends Error {
  constructor() {
    super('model_output_truncated');
    this.name = 'CompletionLengthError';
  }
}

// Provider SDKs return an assistant error message after discarding their HTTP error object.
export const completionResponse = new AsyncLocalStorage<{ status?: number }>();

export function observeCompletionResponse(status: number): void {
  const response = completionResponse.getStore();
  if (response) response.status = status;
}

export class CompletionHttpError extends Error {
  constructor(readonly status: number) {
    super(`model_http_${status}`);
    this.name = 'CompletionHttpError';
  }

  get permanent(): boolean {
    return this.status >= 400 && this.status < 500 && ![401, 403, 408, 429].includes(this.status);
  }
}
