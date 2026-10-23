import { TurnCancelRequestSchema, TurnCancelErrorSchema, validateTurnCancelReply } from '@wivyn/contracts';
import type { TurnCancelReply } from '@wivyn/contracts';
import { AdmissionError } from './agent.js';
import type { Agent } from './agent.js';

export async function turnCancelRequest(agent: Pick<Agent, 'cancelTurn'> | undefined, raw: unknown): Promise<TurnCancelReply> {
  const request = TurnCancelRequestSchema.parse(raw);
  const base = { schemaVersion: 15 as const, id: request.id };
  try {
    if (!agent) throw new Error('unavailable');
    const value = await agent.cancelTurn(request.input);
    return validateTurnCancelReply({ ...base, kind: 'turn_cancel', value }, request);
  } catch (error) {
    const code = error instanceof AdmissionError ? TurnCancelErrorSchema.safeParse(error.code) : { success: false as const };
    return { ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
  }
}
