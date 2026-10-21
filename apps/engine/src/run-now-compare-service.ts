import { RunNowCompareRequestSchema, ProactiveErrorSchema, validateRunNowCompareReply } from '@wivyn/contracts';
import type { RoutineService } from './routines/service.js';
export async function runNowCompareRequest(agent: { proactive: { check(write: boolean): void; routines(): Pick<RoutineService, 'compareRunNow'> } } | undefined, raw: unknown) {
  const request = RunNowCompareRequestSchema.parse(raw);
  const base = { schemaVersion: 14 as const, id: request.id };
  try {
    if (!agent) throw new Error();
    agent.proactive.check(false);
    return validateRunNowCompareReply({ ...base, kind: 'run_now_compare', value: await agent.proactive.routines().compareRunNow(request.input) }, request);
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return validateRunNowCompareReply({ ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' }, request);
  }
}
