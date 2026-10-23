import type { DesktopBridge, ReviewedTaskAdmission, TaskBinding, TaskSummary } from '@wivyn/contracts';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { createAttentionCloser } from './attention-closer';
import { admitTask } from './task-admission';

const REFRESH_MS = 4_000;

export type TaskList = { tasks: TaskSummary[]; /** Some conversations could not be read this time. */ incomplete: boolean };

/** Tasks belong to conversations, so the list reads each one's pages and merges them, newest first. */
async function readTasks(proactive: DesktopBridge['proactive'], conversationIds: string[], archived: boolean): Promise<TaskList> {
  const reads = await Promise.allSettled(conversationIds.map(async conversationId => {
    const all: TaskSummary[] = [];
    let cursor: string | null = null;
    do {
      const page = await proactive.tasks({ conversationId, archived, limit: 32, ...(cursor ? { cursor } : {}) });
      all.push(...page.items);
      cursor = page.next;
    } while (cursor !== null);
    return all;
  }));
  const failed = reads.filter(read => read.status === 'rejected').length;
  if (failed && failed === reads.length) throw new Error('runtime_unavailable');
  const tasks = reads.flatMap(read => (read.status === 'fulfilled' ? read.value : []));
  tasks.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return { tasks, incomplete: failed > 0 };
}

export const useTasks = (conversationIds: string[], archived: boolean) =>
  useBridgeRead(wivyn => readTasks(wivyn.proactive, conversationIds, archived), { deps: [conversationIds.join(), archived], everyMs: REFRESH_MS });

/** Saved task confirmations whose outcome was never settled. Reading them sends nothing. */
export const useRetainedConfirmations = () =>
  useBridgeRead(async wivyn => (wivyn.proactive.confirmations ? wivyn.proactive.confirmations.summaries() : []), { everyMs: 5_000 });

function custody() {
  const { proactive } = bridge();
  if (!proactive.confirmations) throw new Error('runtime_unavailable');
  return { admit: proactive.admit, confirmations: proactive.confirmations };
}

export const startTask = (input: ReviewedTaskAdmission) => admitTask(custody(), input);
export const confirmations = () => custody().confirmations;

const closeAttention = createAttentionCloser(() => bridge().proactive);

/** Lifecycle writes. Each returns whether it was confirmed; a failure explains itself in a toast. */
export const taskControls = {
  async cancel(binding: TaskBinding) {
    try { await bridge().execution.tasks.cancel(binding); return true; }
    catch { toast.error('没能确认已请求停止。再点一次会重试，不会重复。'); return false; }
  },
  async closeAttention(binding: TaskBinding) {
    try { await closeAttention(binding); return true; }
    catch { toast.error('没能确认提醒已关闭。再点一次会原样重试。'); return false; }
  },
  async archive(binding: TaskBinding, archived: boolean) {
    try { await bridge().proactive.archive({ ...binding, archived }); return true; }
    catch { toast.error(archived ? '没能归档这个任务，请重试。' : '没能取消归档，请重试。'); return false; }
  },
};
