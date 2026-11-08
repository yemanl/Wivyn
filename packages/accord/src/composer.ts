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
  /** Whether the conversation's model sees images, so a message may carry them. */
  images: z.boolean(),
});
export type ComposerValue = z.infer<typeof ComposerValueSchema>;
