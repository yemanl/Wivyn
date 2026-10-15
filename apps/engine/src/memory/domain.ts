export * from '@wivyn/contracts';
export class MemoryStoreError extends Error {
  constructor(readonly code: 'conflict' | 'not_found' | 'capacity' | 'corrupt_store') { super(code); }
}
