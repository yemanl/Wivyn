import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

/**
 * `ask_owner` (WIVYN-40): the one place where Wivyn stops and waits for the owner. Wivyn asks a question with
 * up to four choices; the owner answers once, and the answer returns to Wivyn as the tool's result.
 */
/** The tool's name. Its calls reach the transcript as ordinary tool items; the app's ask Module shows them as cards. */
export const ASK_TOOL = 'ask_owner';
export const ASK_LIMITS = { question: 2_000, detail: 4_000, label: 200, description: 400, answer: 4_000, options: 4 } as const;

/** The `ask_owner` call's arguments as Wivyn writes them. The app's ask Module reads its card from them. */
export const AskArgumentsSchema = z.object({
  question: z.string().min(1).max(ASK_LIMITS.question),
  detail: z.string().max(ASK_LIMITS.detail).optional(),
  options: z.array(z.object({ label: z.string().trim().min(1).max(ASK_LIMITS.label), description: z.string().max(ASK_LIMITS.description).optional() })).min(2).max(ASK_LIMITS.options).optional(),
  /** False only with options: then the answer must be one of their labels. */
  allowText: z.boolean().optional(),
});
export type AskArguments = z.infer<typeof AskArgumentsSchema>;

export const AskAnswerTextSchema = z.string().trim().min(1).max(ASK_LIMITS.answer);
export const AskAnswerInputSchema = z.strictObject({ conversationId: z.uuid(), callId: z.string().min(1).max(256), answer: AskAnswerTextSchema });
export type AskAnswerInput = z.infer<typeof AskAnswerInputSchema>;

/**
 * `unknown_ask`: no ask with that call is waiting (never asked, the turn was stopped, or the core has not resumed it yet).
 * `answer_conflict`: it was already answered differently. `invalid_answer`: not one of the choices when only choices are allowed.
 */
export const AskAnswerErrorSchema = z.enum(['unknown_conversation', 'unknown_ask', 'answer_conflict', 'invalid_answer', 'runtime_unavailable']);
export type AskAnswerError = z.infer<typeof AskAnswerErrorSchema>;

/** Errors: `unknown_conversation`, `unknown_ask`, `answer_conflict`, `invalid_answer`. Repeating an answer is safe. */
export const ask = defineContract({
  name: 'ask',
  methods: {
    answer: { input: AskAnswerInputSchema, output: z.strictObject({ callId: z.string().min(1).max(256), answer: AskAnswerTextSchema }) },
  },
});
