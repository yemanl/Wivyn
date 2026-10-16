import { PROACTIVE_REPLY_KINDS, ProactiveReplySchema, ProactiveErrorSchema } from '@wivyn/contracts';
import type { ProactiveRequest } from '@wivyn/contracts';
import type { Agent } from './agent.js';

export async function proactiveRequest(agent: Agent, request: ProactiveRequest) {
  try {
    const read = ['routine_capabilities', 'routine_get', 'routine_page', 'routine_proposal_get', 'routine_proposal_page', 'occurrence_page', 'task_page', 'task_detail', 'result_get', 'inbox_get', 'inbox_page', 'resident_get'].includes(request.operation);
    agent.proactive.check(!read);
    const r = agent.proactive.routines();
    const t = agent.proactive.tasks();
    const i = agent.proactive.inbox();
    let value: unknown;
    switch (request.operation) {
      case 'routine_capabilities': value = await agent.proactive.capabilities(); break;
      case 'routine_propose': value = await r.propose(request.input); break;
      case 'routine_proposal_get': value = await r.proposal(request.input.proposalId); break;
      case 'routine_proposal_page': value = await r.pendingProposals(request.input); break;
      case 'routine_confirm': value = await r.confirm(request.input); break;
      case 'routine_pause': value = await r.pause(request.input); break;
      case 'routine_resume': value = await r.resume(request.input); break;
      case 'routine_end': value = await r.end(request.input); break;
      case 'routine_run_now': value = await r.runNow(request.input); break;
      case 'routine_get': value = await r.routine(request.input.routineId); break;
      case 'routine_page': value = await r.routines(request.input); break;
      case 'occurrence_page': value = await r.occurrences({ routineId: request.input.routineId, limit: request.input.limit, ...(request.input.cursor ? { cursor: request.input.cursor } : {}) }); break;
      case 'task_admit': value = await agent.proactive.admit(request.input); break;
      case 'task_page': value = await t.history.page(request.input); break;
      case 'task_detail': value = await t.history.task(request.input); break;
      case 'task_archive': value = await t.archive(request.input); break;
      case 'task_close_attention': value = await t.closeAttention(request.input); break;
      case 'result_get': value = await t.history.result(request.input.resultId); break;
      case 'result_reference': value = await agent.proactive.reference(request.input); break;
      case 'inbox_get': {
        const item = await i.get({ itemId: request.input.itemId, ...(request.input.conversationId ? { conversationId: request.input.conversationId } : {}) });
        let destination: { conversationId: string } | null;
        switch (item.target.kind) {
          case 'result': destination = await t.history.result(item.target.resultId); break;
          case 'attention': { const task = await t.history.task({ taskId: item.target.taskId, conversationId: item.conversationId }); destination = task?.task ?? null; break; }
          case 'routine': destination = await r.routine(item.target.routineId); break;
          case 'routine_proposal': destination = (await r.proposal(item.target.proposalId))?.proposal ?? null; break;
          case 'action_approval': destination = (await agent.capabilities.action(item.target.proposalId, item.conversationId)).proposal; break;
        }
        value = destination?.conversationId === item.conversationId ? item : null; break;
      }
      case 'inbox_page': value = await i.page({ hidden: request.input.hidden, limit: request.input.limit, ...(request.input.cursor ? { cursor: request.input.cursor } : {}) }); break;
      case 'inbox_decide': value = await i.decide(request.input); break;
      case 'resident_get': value = await i.settings(); break;
      case 'resident_set': value = await i.setSettings(request.input); break;
    }
    if (value === null) return ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: 'error', code: 'not_found' });
    if (['routine_confirm', 'routine_pause', 'routine_resume', 'routine_end', 'routine_run_now', 'task_admit', 'task_archive', 'task_close_attention'].includes(request.operation)) void agent.proactive.wake();
    return ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: PROACTIVE_REPLY_KINDS[request.operation], value });
  } catch (error) {
    const code = ProactiveErrorSchema.safeParse((error as { code?: unknown })?.code);
    return ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: 'error', code: code.success ? code.data : 'runtime_unavailable' });
  }
}
