import { z } from 'zod';

export const MAX_TURN_CANCEL_BYTES = 4_096;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** Terminal shape only: text arrives through the snapshot, never through the cancel reply. */
export const TurnCancelOutcomeSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('answered') }),
  z.strictObject({ status: z.literal('failed') }),
  z.strictObject({ status: z.literal('cancelled') }),
]);
export type TurnCancelOutcome = z.infer<typeof TurnCancelOutcomeSchema>;

export const TurnCancelInputSchema = z.strictObject({ conversationId: z.uuid(), requestId: z.uuid() });
export type TurnCancelInput = z.infer<typeof TurnCancelInputSchema>;

export const TurnCancelRequestSchema = z.strictObject({
  schemaVersion: z.literal(15), id: z.uuid(), operation: z.literal('turn_cancel'), input: TurnCancelInputSchema,
}).refine(value => bytes(value) <= MAX_TURN_CANCEL_BYTES);
export type TurnCancelRequest = z.infer<typeof TurnCancelRequestSchema>;

export const TurnCancelErrorSchema = z.enum(['unknown_conversation', 'unknown_request', 'agent_not_configured', 'policy_denied', 'runtime_unavailable']);

export const TurnCancelReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(15), id: z.uuid(), kind: z.literal('turn_cancel'), value: z.strictObject({ requestId: z.uuid(), outcome: TurnCancelOutcomeSchema }) }),
  z.strictObject({ schemaVersion: z.literal(15), id: z.uuid(), kind: z.literal('error'), code: TurnCancelErrorSchema }),
]).refine(value => bytes(value) <= MAX_TURN_CANCEL_BYTES);
export type TurnCancelReply = z.infer<typeof TurnCancelReplySchema>;

export function validateTurnCancelReply(raw: unknown, request: TurnCancelRequest): TurnCancelReply {
  if (bytes(raw) > MAX_TURN_CANCEL_BYTES) throw new Error('runtime_unavailable');
  const reply = TurnCancelReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && reply.value.requestId !== request.input.requestId) throw new Error('runtime_unavailable');
  return reply;
}
