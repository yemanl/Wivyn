import type { DesktopBridge, InboxItem, Routine, RoutineProposalView, TaskLifecycle, TaskResult } from '@wivyn/contracts';
import { routineStatus, scheduleText } from '../routines/describe';
import { upcomingTime } from '../lib/time';

type Proactive = Pick<DesktopBridge['proactive'], 'result' | 'task' | 'routine' | 'proposal'>;

export type ItemDetail =
  | { kind: 'result'; result: TaskResult }
  | { kind: 'attention'; task: TaskLifecycle }
  | { kind: 'routine_proposal'; view: RoutineProposalView }
  | { kind: 'routine'; routine: Routine }
  | { kind: 'action_approval' }
  | { kind: 'unavailable' };

/** What a row shows. An Inbox item only names its target, so the title comes from reading that target. */
export type ItemView = { title: string; line: string; detail: ItemDetail };

export const kindLabel: Record<InboxItem['target']['kind'], string> = {
  result: '任务结果', attention: '任务', action_approval: '文件 Action', routine_proposal: 'Routine 提案', routine: 'Routine',
};

const attentionReason: Record<TaskLifecycle['task']['reason'], string> = {
  none: '任务停了下来，等你决定下一步', provider_unavailable: '模型服务不可用，任务停了下来', policy_denied: '权限不允许，任务停了下来',
  native_failed: '任务运行失败', uncertain_effect: '有一步的结果未知，需要你核对', result_unavailable: '结果没能保存',
};

const firstLine = (text: string) => text.trim().split('\n', 1)[0] ?? '';

export async function describeItem(item: InboxItem, proactive: Proactive): Promise<ItemView> {
  const { target } = item;
  switch (target.kind) {
    case 'result': {
      const result = await proactive.result({ resultId: target.resultId });
      const title = result.routineId
        ? (await proactive.routine({ routineId: result.routineId })).title
        : firstLine((await proactive.task({ conversationId: result.conversationId, taskId: result.taskId })).task.content);
      return { title, line: firstLine(result.answer) || '结果为空', detail: { kind: 'result', result } };
    }
    case 'attention': {
      const task = await proactive.task({ conversationId: item.conversationId, taskId: target.taskId });
      return { title: firstLine(task.task.content), line: attentionReason[task.task.reason], detail: { kind: 'attention', task } };
    }
    case 'routine_proposal': {
      const view = await proactive.proposal({ proposalId: target.proposalId });
      const { proposal } = view;
      return {
        title: proposal.title,
        line: `${proposal.expectedRevision > 0 ? '修改计划 · ' : ''}${scheduleText(proposal.schedule)}`,
        detail: { kind: 'routine_proposal', view },
      };
    }
    case 'routine': {
      const routine = await proactive.routine({ routineId: target.routineId });
      const next = routine.status === 'active' && routine.nextAt ? ` · 下次 ${upcomingTime(routine.nextAt)}` : '';
      return { title: routine.title, line: `${routineStatus[routine.status].label}${next}`, detail: { kind: 'routine', routine } };
    }
    case 'action_approval':
      return { title: '有一个文件 Action 等你确认', line: '在原对话里查看预览并回答', detail: { kind: 'action_approval' } };
  }
}

export const unavailableView = (item: InboxItem): ItemView => ({
  title: kindLabel[item.target.kind], line: '暂时读不到详情', detail: { kind: 'unavailable' },
});

/** Still waiting on the owner: an unclosed attention, a live proposal, or an unread Action. */
export function needsYou(item: InboxItem, view: ItemView | undefined, setAside: ReadonlySet<string>, now = Date.now()): boolean {
  if (item.hidden) return false;
  switch (view?.detail.kind) {
    case 'attention': return view.detail.task.task.status === 'needs_attention' && view.detail.task.attentionClosedAt === null;
    case 'routine_proposal': {
      const { state, proposal } = view.detail.view;
      return state === 'pending' && Date.parse(proposal.expiresAt) > now && !setAside.has(proposal.proposalId);
    }
    case 'action_approval': return !item.read;
    default: return false;
  }
}
