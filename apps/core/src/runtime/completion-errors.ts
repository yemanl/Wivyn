import { AsyncLocalStorage } from 'node:async_hooks';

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
