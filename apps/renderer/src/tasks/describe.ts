import type { ExecutionBudget, TaskSummary } from '@wivyn/contracts';
import { CircleCheck, CircleDashed, CircleMinus, CircleSlash, CircleX, LoaderCircle, TriangleAlert, type LucideIcon } from 'lucide-react';

type Status = Pick<TaskSummary, 'status' | 'cancelRequested' | 'attentionClosedAt'>;

export const isActive = (task: Pick<TaskSummary, 'status'>) => task.status === 'queued' || task.status === 'running';
export const waitsOnOwner = (task: Pick<TaskSummary, 'status' | 'attentionClosedAt'>) => task.status === 'needs_attention' && task.attentionClosedAt === null;
/** Stopped for good: the only state a new attempt may start from. */
export const isStopped = (task: Status) =>
  task.status === 'failed' || task.status === 'cancelled' || (task.status === 'needs_attention' && task.attentionClosedAt !== null);

export function statusOf(task: Status): { label: string; icon: LucideIcon; tone: string } {
  if (isActive(task) && task.cancelRequested) return { label: '正在停止', icon: LoaderCircle, tone: 'text-waiting animate-spin' };
  switch (task.status) {
    case 'queued': return { label: '排队中', icon: CircleDashed, tone: 'text-waiting' };
    case 'running': return { label: '进行中', icon: LoaderCircle, tone: 'text-live animate-spin motion-reduce:animate-none' };
    case 'completed': return { label: '已完成', icon: CircleCheck, tone: 'text-success' };
    case 'failed': return { label: '失败', icon: CircleX, tone: 'text-destructive' };
    case 'cancelled': return { label: '已停止', icon: CircleSlash, tone: 'text-subtle-foreground' };
    case 'needs_attention': return task.attentionClosedAt === null
      ? { label: '需要你处理', icon: TriangleAlert, tone: 'text-destructive' }
      : { label: '已停下', icon: CircleMinus, tone: 'text-subtle-foreground' };
  }
}

export const reasonText: Record<TaskSummary['reason'], string | null> = {
  none: null, provider_unavailable: '模型服务不可用', policy_denied: '权限不允许',
  native_failed: '运行出错', uncertain_effect: '有一步的结果未知', result_unavailable: '结果没能保存',
};

/** What the owner is asked to do before closing a task's reminder. */
export const attentionAsk: Record<TaskSummary['reason'], string> = {
  none: '任务停了下来，等你决定下一步。',
  provider_unavailable: '模型服务不可用，任务停了下来。服务恢复后可以再试一次。',
  policy_denied: '当前权限不允许任务继续，它停了下来。',
  native_failed: '任务运行出错，停了下来。',
  uncertain_effect: '任务有一步已经发出但没有收到结果，可能已经生效，也可能没有。请先自己核对，再关闭提醒；Wivyn 不会自动重做这一步。',
  result_unavailable: '任务做完了，但结果没能保存。',
};

export const firstLine = (text: string) => text.trim().split('\n', 1)[0] ?? '';

export const usageText = (execution: NonNullable<TaskSummary['execution']>) =>
  `已用 ${execution.modelRequests}/${execution.limit.modelRequests} 次模型请求 · ${execution.toolCalls}/${execution.limit.toolCalls} 次工具调用`;

export const budgetLimits = {
  modelRequests: { min: 1, max: 32 },
  toolCalls: { min: 0, max: 128 },
  minutes: { min: 1, max: 60 },
} as const;

export const toBudget = ({ modelRequests, toolCalls, minutes }: { modelRequests: number; toolCalls: number; minutes: number }): ExecutionBudget =>
  ({ modelRequests, toolCalls, durationMs: minutes * 60_000 });

/** Why the Engine did not start a task, in the owner's words. */
export function refusalText(code: string): string {
  switch (code) {
    case 'capacity': return '同时运行的任务已满（最多 4 个）。等一个结束后再开始。';
    case 'policy_denied': return '当前权限不允许这个任务，没有开始。';
    case 'provider_unavailable': return '模型服务不可用，没有开始。';
    case 'connection_required': return '需要联网，没有开始。';
    case 'confirmation_full': return '待核对的任务确认太多，或指令太长，没有提交。先处理待核对的确认，或缩短指令。';
    case 'not_stopped': return '原任务还没有停下，不能再试一次。';
    case 'not_found': return '原任务或对话已经不在了，没有开始。';
    default: return '没有开始任务。可以修改后再试。';
  }
}
