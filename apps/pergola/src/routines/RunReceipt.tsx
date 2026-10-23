import { Button } from '@/components/ui/button';
import { useInboxView } from '@/inbox/inbox-store';
import { relativeTime } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useTasksView } from '@/tasks/tasks-store';
import { occurrenceReason, occurrenceStatus } from './describe';
import { refreshReceipt, useRunNowReceipts } from './use-run-now';

/**
 * The receipt for one requested run: the reservation the Engine saved is one fact, and the task's
 * outcome is another, so they get their own lines and only the task line opens the task.
 */
export function RunReceipt({ routineId }: { routineId: string }) {
  const receipt = useRunNowReceipts(s => s.byRoutine[routineId]);
  if (!receipt) return null;
  const ack = receipt.acknowledgement;
  const read = receipt.confirmed;
  const tone = receipt.status === 'unavailable' ? 'text-destructive'
    : read?.status === 'admitted' || read?.status === 'settled' ? 'text-success' : 'text-waiting';
  const open = () => {
    if (!read?.taskId) return;
    useTasksView.getState().set({ archived: false });
    useInboxView.getState().set({ tab: 'tasks', openTask: read.taskId });
  };
  return (
    <section aria-label="立即运行回执" className="flex flex-col gap-1.5 rounded-xl border bg-card p-4">
      <h3 className="text-xs font-medium text-subtle-foreground">立即运行回执</h3>
      <p className="text-xs text-muted-foreground">
        已预约 <time dateTime={ack.scheduledAt}>{relativeTime(ack.scheduledAt)}</time>
        · {occurrenceStatus[ack.status]}{occurrenceReason[ack.reason] ? `：${occurrenceReason[ack.reason]}` : ''}
      </p>
      <p role="status" className={cn('text-xs', tone)}>
        {receipt.status === 'loading' ? '正在读取这次运行的状态…'
          : read ? `最近核对：${occurrenceStatus[read.status]}${read.taskId ? '，任务已开始。' : '。'}`
            : '还没有核对过运行状态。已预约不等于任务成功，结果以任务为准。'}
      </p>
      {receipt.message && <p role="alert" className="text-xs text-destructive">{receipt.message}</p>}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={receipt.status === 'loading'}
          onClick={() => void refreshReceipt(receipt.input, ack)}>
          刷新运行状态
        </Button>
        {read?.taskId
          ? <Button variant="outline" size="sm" onClick={open}>打开对应任务</Button>
          : <span className="text-xs text-subtle-foreground">任务还没开始，刷新后可打开。</span>}
      </div>
    </section>
  );
}
