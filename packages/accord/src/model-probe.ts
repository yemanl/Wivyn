import { z } from 'zod';
import { ModelInputSchema } from './settings.js';

export const ModelProbeInputSchema = ModelInputSchema.extend({ modelId: z.string().trim().max(200) });
export const ModelProbeCodeSchema = z.enum(['auth', 'model', 'url', 'network', 'timeout', 'unsupported', 'invalid_response', 'key_required', 'runtime_unavailable']);
export type ModelProbeCode = z.infer<typeof ModelProbeCodeSchema>;
export const ModelProbeRequestSchema = z.strictObject({ schemaVersion: z.literal(19), id: z.uuid(), operation: z.enum(['model_discover', 'model_test']), input: ModelProbeInputSchema });
export type ModelProbeRequest = z.infer<typeof ModelProbeRequestSchema>;
export const ModelProbeReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(19), id: z.uuid(), kind: z.literal('model_discover'), models: z.array(z.string().min(1).max(200)).max(256) }),
  z.strictObject({ schemaVersion: z.literal(19), id: z.uuid(), kind: z.literal('model_test') }),
  z.strictObject({ schemaVersion: z.literal(19), id: z.uuid(), kind: z.literal('error'), code: ModelProbeCodeSchema }),
]);
export function validateModelProbeReply(value: unknown, request: ModelProbeRequest) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > 65_536) throw new Error('runtime_unavailable');
  const reply = ModelProbeReplySchema.parse(value);
  if (reply.id !== request.id || reply.kind !== 'error' && reply.kind !== request.operation) throw new Error('runtime_unavailable');
  return reply;
}
