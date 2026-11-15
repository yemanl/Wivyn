export class CompletionLengthError extends Error {
  constructor() { super('model_output_truncated'); this.name = 'CompletionLengthError'; }
}
