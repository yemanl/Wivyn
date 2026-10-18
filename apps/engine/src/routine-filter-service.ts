import { RoutineFilteredRequestSchema, ProactiveErrorSchema, validateRoutineFilteredReply } from '@wivyn/contracts';
import type { RoutineFilteredReply } from '@wivyn/contracts';
import type { RoutineService } from './routines/service.js';
type PrivateRoutineReader = { proactive: { check(write: boolean): void; routines(): Pick<RoutineService, 'routinesFiltered'> } };

/** A private read projection; no admission, wake, decision or provider work. */
export async function routineFilteredRequest(agent: PrivateRoutineReader | undefined, raw: unknown): Promise<RoutineFilteredReply> {
  const request = RoutineFilteredRequestSchema.parse(raw);
  const base = { schemaVersion: 11 as const, id: request.id };
  try {
    if (!agent) throw new Error();
    agent.proactive.check(false);
    const value = await agent.proactive.routines().routinesFiltered(request.input);
    return validateRoutineFilteredReply({ ...base, kind: 'routine_page_filtered', value }, request);
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return { ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
  }
}
