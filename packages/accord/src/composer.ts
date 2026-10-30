import { z } from 'zod';

export const ComposerModelSchema = z.strictObject({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  provider: z.string().min(1).max(100),
  providerName: z.string().min(1).max(100).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000).optional(),
});
const tokens = z.number().int().nonnegative().safe();
export const ComposerContextSchema = z.strictObject({
  tokens, reportedTokens: tokens.nullable(), estimatedTokens: tokens, limit: tokens.positive(),
  compaction: z.strictObject({ enabled: z.boolean(), blockingAt: z.number().int().safe(), backgroundAt: z.number().int().safe().nullable() }),
  compacting: z.boolean(),
});
export const ComposerValueSchema = z.strictObject({
  conversationId: z.uuid(),
  models: z.array(ComposerModelSchema).max(256),
  current: z.string().min(1).max(200).nullable(),
  currentProvider: z.string().min(1).max(100).nullable().optional(),
  context: ComposerContextSchema.nullable(),
});
export type ComposerValue = z.infer<typeof ComposerValueSchema>;
export const ComposerRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(18), id: z.uuid(), operation: z.literal('composer_get'), input: z.strictObject({ conversationId: z.uuid() }) }),
  z.strictObject({ schemaVersion: z.literal(18), id: z.uuid(), operation: z.literal('composer_model'), input: z.strictObject({ conversationId: z.uuid(), provider: z.string().min(1).max(100).optional(), modelId: z.string().min(1).max(200) }) }),
]);
export type ComposerRequest = z.infer<typeof ComposerRequestSchema>;
export const ComposerReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(18), id: z.uuid(), kind: z.literal('composer'), value: ComposerValueSchema }),
  z.strictObject({ schemaVersion: z.literal(18), id: z.uuid(), kind: z.literal('error'), code: z.enum(['invalid_request', 'runtime_unavailable']) }),
]);
export const MAX_COMPOSER_REQUEST_BYTES = 4096;
export const MAX_COMPOSER_REPLY_BYTES = 65_536;
export function validateComposerReply(value: unknown, request: ComposerRequest) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_COMPOSER_REPLY_BYTES) throw new Error('runtime_unavailable');
  const reply = ComposerReplySchema.parse(value);
  if (reply.id !== request.id || reply.kind === 'composer' && (
    reply.value.conversationId !== request.input.conversationId ||
    request.operation === 'composer_model' && (reply.value.current !== request.input.modelId || request.input.provider !== undefined && reply.value.currentProvider !== request.input.provider)
  )) throw new Error('runtime_unavailable');
  return reply;
}
export interface ComposerBridge {
  get(conversationId: string): Promise<ComposerValue>;
  model(conversationId: string, modelId: string, provider?: string): Promise<ComposerValue>;
}
