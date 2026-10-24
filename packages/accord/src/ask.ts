import { z } from 'zod';

/**
 * `ask_owner` (WIVYN-40): the one place where Wivyn stops and waits for the owner. Wivyn asks a question with
 * up to four choices; the owner answers once, and the answer returns to Wivyn as the tool's result.
 */
export const ASK_LIMITS = { question: 2_000, detail: 4_000, label: 200, description: 400, answer: 4_000, options: 4 } as const;
export const MAX_ASK_ANSWER_BYTES = 16_384;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

export const AskOptionSchema = z.strictObject({
  label: z.string().trim().min(1).max(ASK_LIMITS.label),
  description: z.string().max(ASK_LIMITS.description).nullable(),
});
export type AskOption = z.infer<typeof AskOptionSchema>;

/** What the transcript shows of one ask; Heartwood projects it from the `ask_owner` call and its result. */
export const AskSchema = z.strictObject({
  question: z.string().min(1).max(ASK_LIMITS.question),
  detail: z.string().max(ASK_LIMITS.detail).nullable(),
  options: z.array(AskOptionSchema).max(ASK_LIMITS.options),
  /** False only with options: then the answer must be one of their labels. */
  allowText: z.boolean(),
  status: z.enum(['open', 'answered', 'cancelled']),
  answer: z.string().max(ASK_LIMITS.answer).nullable(),
});
export type Ask = z.infer<typeof AskSchema>;

export const AskAnswerTextSchema = z.string().trim().min(1).max(ASK_LIMITS.answer);
export const AskAnswerInputSchema = z.strictObject({ conversationId: z.uuid(), callId: z.string().min(1).max(256), answer: AskAnswerTextSchema });
export type AskAnswerInput = z.infer<typeof AskAnswerInputSchema>;

export const AskAnswerRequestSchema = z.strictObject({
  schemaVersion: z.literal(16), id: z.uuid(), operation: z.literal('ask_answer'), input: AskAnswerInputSchema,
}).refine(value => bytes(value) <= MAX_ASK_ANSWER_BYTES);
export type AskAnswerRequest = z.infer<typeof AskAnswerRequestSchema>;

/**
 * `unknown_ask`: no ask with that call is waiting (never asked, the turn was stopped, or Heartwood has not resumed it yet).
 * `answer_conflict`: it was already answered differently. `invalid_answer`: not one of the choices when only choices are allowed.
 */
export const AskAnswerErrorSchema = z.enum(['unknown_conversation', 'unknown_ask', 'answer_conflict', 'invalid_answer', 'runtime_unavailable']);
export type AskAnswerError = z.infer<typeof AskAnswerErrorSchema>;

export const AskAnswerReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(16), id: z.uuid(), kind: z.literal('ask_answer'), value: z.strictObject({ callId: z.string().min(1).max(256), answer: AskAnswerTextSchema }) }),
  z.strictObject({ schemaVersion: z.literal(16), id: z.uuid(), kind: z.literal('error'), code: AskAnswerErrorSchema }),
]).refine(value => bytes(value) <= MAX_ASK_ANSWER_BYTES);
export type AskAnswerReply = z.infer<typeof AskAnswerReplySchema>;

/** A reply belongs to its request: same envelope ID, and on success the same call and answer. */
export function validateAskAnswerReply(raw: unknown, request: AskAnswerRequest): AskAnswerReply {
  if (bytes(raw) > MAX_ASK_ANSWER_BYTES) throw new Error('runtime_unavailable');
  const reply = AskAnswerReplySchema.parse(raw);
  if (reply.id !== request.id || reply.kind !== 'error' && (reply.value.callId !== request.input.callId || reply.value.answer !== request.input.answer.trim())) throw new Error('runtime_unavailable');
  return reply;
}
