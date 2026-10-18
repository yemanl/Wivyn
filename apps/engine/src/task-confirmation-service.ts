import { TaskAdmissionCompareRequestSchema, validateTaskAdmissionCompareReply, ProactiveErrorSchema } from '@wivyn/contracts';
import type { Agent } from './agent.js';
export async function taskAdmissionCompareRequest(agent: { proactive: Pick<Agent['proactive'], 'check' | 'tasks'> } | undefined, raw: unknown) {
  const request = TaskAdmissionCompareRequestSchema.parse(raw);
  const base = { schemaVersion: 12 as const, id: request.id };
  try {
    if (!agent) throw new Error();
    agent.proactive.check(false);
    return validateTaskAdmissionCompareReply({ ...base, kind: 'task_admission_compare', value: await agent.proactive.tasks().compare(request.input) }, request);
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return validateTaskAdmissionCompareReply({ ...base, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' }, request);
  }
}
