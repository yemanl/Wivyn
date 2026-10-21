import { OccurrenceGetRequestSchema, ProactiveErrorSchema, validateOccurrenceGetReply } from '@wivyn/contracts';
import type { OccurrenceGetReply } from '@wivyn/contracts';
import type { RoutineService } from './routines/service.js';
type Reader = { proactive: { check(write: boolean): void; routines(): Pick<RoutineService, 'occurrence'> } };
export async function occurrenceGetRequest(agent: Reader | undefined, raw: unknown): Promise<OccurrenceGetReply> {
  const request = OccurrenceGetRequestSchema.parse(raw);
  const base = { schemaVersion: 13 as const, id: request.id };
  try {
    if (!agent) throw new Error();
    agent.proactive.check(false);
    const value = await agent.proactive.routines().occurrence(request.input);
    return validateOccurrenceGetReply({ ...base, kind: 'occurrence_get', value }, request);
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return { ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' };
  }
}
