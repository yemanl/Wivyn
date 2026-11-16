import { AsyncLocalStorage } from 'node:async_hooks';

export class CompletionLengthError extends Error {
  constructor() { super('model_output_truncated'); this.name = 'CompletionLengthError'; }
}

// Provider SDKs return an assistant error message after discarding their HTTP error object.
export const completionResponse = new AsyncLocalStorage<{ status?: number }>();
export function observeCompletionResponse(status: number) {
  const response = completionResponse.getStore();
  if (response) response.status = status;
}
export class CompletionHttpError extends Error {
  constructor(readonly status: number) {
    super(`model_http_${status}`);
    this.name = 'CompletionHttpError';
  }
  get permanent() { return this.status >= 400 && this.status < 500 && ![401, 403, 408, 429].includes(this.status); }
}
