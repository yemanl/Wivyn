import { z } from 'zod';

export const MemoryIdSchema = z.uuid();
export const MemoryCategorySchema = z.enum(['preference', 'project_fact', 'decision', 'experience']);
// Bounds count Unicode code points, including supplementary-plane characters.
const boundedText = (max: number) => z.string().trim().refine(value => {
  const length = Array.from(value).length;
  return length >= 1 && length <= max;
}, `Expected 1–${max} Unicode characters`);
export const MemoryScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('global') }),
  z.strictObject({ kind: z.literal('project'), projectKey: boundedText(80) }),
]);
export type MemorySource = { kind: 'manual'; conversationId?: string };
export const MemorySourceSchema = z.strictObject({ kind: z.literal('manual'), conversationId: MemoryIdSchema.optional() })
  .transform(({ kind, conversationId }): MemorySource => conversationId === undefined ? { kind } : { kind, conversationId });
export const MemoryCreateSchema = z.strictObject({
  id: MemoryIdSchema, category: MemoryCategorySchema, scope: MemoryScopeSchema,
  text: boundedText(1_200), source: MemorySourceSchema,
});
export const MemoryRevisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const MemoryRecordSchema = MemoryCreateSchema.extend({
  createdAt: z.iso.datetime({ precision: 3 }), updatedAt: z.iso.datetime({ precision: 3 }), revision: MemoryRevisionSchema,
}).refine(value => value.updatedAt >= value.createdAt, 'Invalid timestamp order');
export const MemoryListSchema = z.strictObject({ scope: MemoryScopeSchema.optional(), category: MemoryCategorySchema.optional() });
export const MemorySearchSchema = MemoryListSchema.extend({ query: boundedText(200), limit: z.number().int().min(1).max(10).optional() });
export const MemoryUpdateSchema = z.strictObject({
  id: MemoryIdSchema, expectedRevision: MemoryRevisionSchema,
  patch: z.strictObject({ text: boundedText(1_200).optional(), category: MemoryCategorySchema.optional(), scope: MemoryScopeSchema.optional() }),
});
export const MemoryRemoveSchema = z.strictObject({ id: MemoryIdSchema, expectedRevision: MemoryRevisionSchema });

export type MemoryCategory = z.infer<typeof MemoryCategorySchema>;
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;
export type MemorySearchInput = z.infer<typeof MemorySearchSchema>;
export type MemoryListInput = z.infer<typeof MemoryListSchema>;
export interface MemoryReadPort {
  list(input?: MemoryListInput): Promise<MemoryRecord[]>;
  get(id: string): Promise<MemoryRecord | null>;
  search(input: MemorySearchInput): Promise<MemoryRecord[]>;
}
export interface MemoryWritePort extends MemoryReadPort {
  create(input: z.infer<typeof MemoryCreateSchema>): Promise<MemoryRecord>;
  update(input: z.infer<typeof MemoryUpdateSchema>): Promise<MemoryRecord>;
  remove(input: z.infer<typeof MemoryRemoveSchema>): Promise<{ deleted: boolean }>;
}
export class MemoryStoreError extends Error {
  constructor(readonly code: 'conflict' | 'not_found' | 'capacity' | 'corrupt_store') { super(code); }
}
