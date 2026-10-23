import { z } from 'zod';
import { SkillIdSchema, SkillInstructionsSchema } from './skills.js';

export const MAX_SKILL_REQUEST_BYTES = 4_096;
export const MAX_SKILL_REPLY_BYTES = 131_072;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
export const SkillInstructionsRequestSchema = z.strictObject({
  schemaVersion: z.literal(9), id: z.uuid(), operation: z.literal('skill_instructions_get'),
  input: z.strictObject({ id: SkillIdSchema }),
}).refine(value => bytes(value) <= MAX_SKILL_REQUEST_BYTES);
export const SkillInstructionsReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(9), id: z.uuid(), kind: z.literal('skill_instructions_get'),
    value: SkillInstructionsSchema.refine(value => value.skill.enabled) }),
  z.strictObject({ schemaVersion: z.literal(9), id: z.uuid(), kind: z.literal('error'),
    code: z.enum(['invalid_request', 'skill_unavailable', 'runtime_unavailable']) }),
]).refine(value => bytes(value) <= MAX_SKILL_REPLY_BYTES);
export type SkillInstructionsRequest = z.infer<typeof SkillInstructionsRequestSchema>;
export type SkillInstructionsReply = z.infer<typeof SkillInstructionsReplySchema>;
/** Bind both transport correlation and the exact enabled Engine identity. */
export function validateSkillInstructionsReply(input: unknown, request: SkillInstructionsRequest): SkillInstructionsReply {
  if (bytes(input) > MAX_SKILL_REPLY_BYTES) throw new Error('runtime_unavailable');
  const reply = SkillInstructionsReplySchema.parse(input);
  if (reply.id !== request.id || reply.kind !== 'error' && reply.value.skill.id !== request.input.id)
    throw new Error('runtime_unavailable');
  return reply;
}
