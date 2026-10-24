import { AskAnswerRequestSchema, AskAnswerErrorSchema, validateAskAnswerReply } from '@wivyn/accord';
import type { AskAnswerReply } from '@wivyn/accord';
import { AdmissionError } from './agent.js';
import type { Agent } from './agent.js';

export async function askAnswerRequest(agent: Pick<Agent, 'answerAsk'> | undefined, raw: unknown): Promise<AskAnswerReply> {
  const request = AskAnswerRequestSchema.parse(raw);
  const base = { schemaVersion: 16 as const, id: request.id };
  try {
    if (!agent) throw new Error('unavailable');
    const value = await agent.answerAsk(request.input);
    return validateAskAnswerReply({ ...base, kind: 'ask_answer', value }, request);
  } catch (error) {
    const code = error instanceof AdmissionError ? AskAnswerErrorSchema.safeParse(error.code) : { success: false as const };
    return { ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
  }
}
