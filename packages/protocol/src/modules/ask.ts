import { z } from 'zod';
import { defineContract } from '../contract.js';
import { AskAnswerInputSchema, AskAnswerTextSchema } from '../ask.js';

/** Errors: `unknown_conversation`, `unknown_ask`, `answer_conflict`, `invalid_answer`. Repeating an answer is safe. */
export const ask = defineContract({
  name: 'ask',
  methods: {
    answer: { input: AskAnswerInputSchema, output: z.strictObject({ callId: z.string().min(1).max(256), answer: AskAnswerTextSchema }) },
  },
});
