import { z } from 'zod';

/**
 * `ask_owner` (WIVYN-40): the one place where Wivyn stops and waits for the owner. Wivyn asks a question with
 * up to four choices; the owner answers once, and the answer returns to Wivyn as the tool's result.
 */
/** The tool's name; the transcript reads its calls as ask cards. */
export const ASK_TOOL = 'ask_owner';
export const ASK_LIMITS = { question: 2_000, detail: 4_000, label: 200, description: 400, answer: 4_000, options: 4 } as const;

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

/**
 * `unknown_ask`: no ask with that call is waiting (never asked, the turn was stopped, or Heartwood has not resumed it yet).
 * `answer_conflict`: it was already answered differently. `invalid_answer`: not one of the choices when only choices are allowed.
 */
export const AskAnswerErrorSchema = z.enum(['unknown_conversation', 'unknown_ask', 'answer_conflict', 'invalid_answer', 'runtime_unavailable']);
export type AskAnswerError = z.infer<typeof AskAnswerErrorSchema>;

