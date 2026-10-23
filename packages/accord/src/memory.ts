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
export const ManualMemorySourceSchema = z.strictObject({ kind: z.literal('manual'), conversationId: MemoryIdSchema.optional() })
  .transform(({ kind, conversationId }): { kind: 'manual'; conversationId?: string } => conversationId === undefined ? { kind } : { kind, conversationId });
export const AutoMemorySourceSchema = z.strictObject({
  kind: z.literal('auto'), conversationId: MemoryIdSchema, requestId: MemoryIdSchema,
  evidenceHash: z.string().regex(/^[a-f0-9]{64}$/u),
});
export const MemorySourceSchema = z.union([ManualMemorySourceSchema, AutoMemorySourceSchema]);
export type MemorySource = z.infer<typeof MemorySourceSchema>;
export const MemoryAuthoritySchema = z.enum(['user', 'automatic']);
export type MemoryAuthority = z.infer<typeof MemoryAuthoritySchema>;
const identityKey = boundedText(80).transform(value => value.normalize('NFKC').toLowerCase().trim())
  .pipe(boundedText(80));
export const AutoMemoryIdentitySchema = z.strictObject({ subjectKey: identityKey, attributeKey: identityKey });
export type AutoMemoryIdentity = z.infer<typeof AutoMemoryIdentitySchema>;
// Desktop create stays manual-only; automatic writes use an Engine-private port.
export const MemoryCreateSchema = z.strictObject({
  id: MemoryIdSchema, category: MemoryCategorySchema, scope: MemoryScopeSchema,
  text: boundedText(1_200), source: ManualMemorySourceSchema,
});
export const MemoryRevisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const MemoryRecordSchema = MemoryCreateSchema.extend({
  source: MemorySourceSchema,
  // Optional only for existing public v3 consumers; persisted v2 rows require authority.
  authority: MemoryAuthoritySchema.optional(), identity: AutoMemoryIdentitySchema.optional(),
  latestAutoEvidence: AutoMemorySourceSchema.optional(),
  createdAt: z.iso.datetime({ precision: 3 }), updatedAt: z.iso.datetime({ precision: 3 }), revision: MemoryRevisionSchema,
}).refine(value => value.updatedAt >= value.createdAt, 'Invalid timestamp order')
  .refine(value => value.source.kind !== 'auto' || (value.authority !== undefined && value.identity !== undefined), 'Missing automatic metadata')
  .refine(value => value.authority !== 'automatic' || value.source.kind === 'auto', 'Invalid automatic authority');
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

export const MAX_MEMORY_REQUEST_BYTES = 16_384;
export const MAX_MEMORY_REPLY_BYTES = 3_000_000;
const envelope = { schemaVersion: z.literal(3), id: z.uuid() };
export const MemoryRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...envelope, operation: z.literal('memory_list'), input: MemoryListSchema }),
  z.strictObject({ ...envelope, operation: z.literal('memory_get'), input: z.strictObject({ id: MemoryIdSchema }) }),
  z.strictObject({ ...envelope, operation: z.literal('memory_search'), input: MemorySearchSchema }),
  z.strictObject({ ...envelope, operation: z.literal('memory_create'), input: MemoryCreateSchema }),
  z.strictObject({ ...envelope, operation: z.literal('memory_update'), input: MemoryUpdateSchema }),
  z.strictObject({ ...envelope, operation: z.literal('memory_delete'), input: MemoryRemoveSchema }),
]);
export const MemoryErrorSchema = z.enum(['invalid_request', 'unknown_conversation', 'conflict', 'not_found', 'capacity', 'memory_unavailable', 'runtime_unavailable']);
export const MemoryReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('memory_list'), value: z.array(MemoryRecordSchema).max(256) }),
  z.strictObject({ ...envelope, kind: z.literal('memory_get'), value: MemoryRecordSchema.nullable() }),
  z.strictObject({ ...envelope, kind: z.literal('memory_search'), value: z.array(MemoryRecordSchema).max(10) }),
  z.strictObject({ ...envelope, kind: z.literal('memory_create'), value: MemoryRecordSchema }),
  z.strictObject({ ...envelope, kind: z.literal('memory_update'), value: MemoryRecordSchema }),
  z.strictObject({ ...envelope, kind: z.literal('memory_delete'), value: z.strictObject({ deleted: z.boolean() }) }),
  z.strictObject({ ...envelope, kind: z.literal('error'), code: MemoryErrorSchema }),
]);
export type MemoryRequest = z.infer<typeof MemoryRequestSchema>;

// Private automatic-learning v4: policy status only, never evidence or write decisions.
export const AutomaticMemoryStatusSchema = z.strictObject({ enabled: z.boolean(), available: z.boolean(), blocked: z.boolean() });
const automaticEnvelope = { schemaVersion: z.literal(4), id: z.uuid() };
export const AutomaticMemoryRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...automaticEnvelope, operation: z.literal('automatic_status'), input: z.strictObject({}) }),
  z.strictObject({ ...automaticEnvelope, operation: z.literal('automatic_set'), input: z.strictObject({ enabled: z.boolean() }) }),
]);
export const AutomaticMemoryReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...automaticEnvelope, kind: z.literal('automatic_status'), value: AutomaticMemoryStatusSchema }),
  z.strictObject({ ...automaticEnvelope, kind: z.literal('automatic_set'), value: AutomaticMemoryStatusSchema }),
  z.strictObject({ ...automaticEnvelope, kind: z.literal('error'), code: MemoryErrorSchema }),
]);
export interface AutomaticMemoryPort {
  status(): Promise<z.infer<typeof AutomaticMemoryStatusSchema>>;
  setEnabled(enabled: boolean): Promise<z.infer<typeof AutomaticMemoryStatusSchema>>;
}
