import { z } from 'zod';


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

