import type { TaskBinding, TaskLifecycle, TaskSummary } from '@wivyn/contracts';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Quote } from '@/inbox/InboxDetail';
import { bridge } from '@/lib/bridge';
import { relativeTime } from '@/lib/time';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { ActivityTrace } from '@/transcript/ActivityTrace';
import type { ActivityState } from '@/transcript/activity-state';
import { watchActivity } from '@/transcript/watch-activity';
import { attentionAsk, firstLine, isActive, isStopped, usageText, waitsOnOwner } from './describe';
import { taskControls } from './use-tasks';

type Props = {
  summary: TaskSummary;
  origin: string | null;
  writable: boolean;
  changed: () => void;
  openConversation?: (() => void) | undefined;
  retry: (task: TaskLifecycle) => void;
};

/** One task opened in place: what it was asked, what it is doing now, and what it produced. */
export function TaskDetail({ summary, origin, writable, changed, openConversation, retry }: Props) {
  const binding = { taskId: summary.taskId, conversationId: summary.conversationId };
  const active = isActive(summary);
  // The list already polls; the detail re-reads when the summary moves and keeps the last good copy.
  const [read] = useBridgeRead(wivyn => wivyn.proactive.task(binding), {
    deps: [summary.taskId, summary.status, summary.cancelRequested, summary.attentionClosedAt, summary.execution?.modelRequests, summary.execution?.toolCalls],
  });
  const last = useRef<TaskLifecycle | null>(null);
  if (read.status === 'ready') last.current = read.value;
  const detail = last.current;
  const content = detail?.task.content ?? summary.preview;
  const [busy, setBusy] = useState(false);
  const run = async (write: () => Promise<boolean>) => { setBusy(true); await write(); setBusy(false); changed(); };

  const meta = [
    origin && `来自「${origin}」`,
    summary.createdAt && `开始于 ${relativeTime(summary.createdAt)}`,
    summary.settledAt && `结束于 ${relativeTime(summary.settledAt)}`,
    summary.execution && usageText(summary.execution),
    summary.retryOf && '这是一次再试',
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-3">
      {waitsOnOwner(summary) && (
        <div role="status" className="flex flex-col gap-2 rounded-lg bg-destructive-soft px-3 py-2.5 text-sm text-foreground">
          <p>{attentionAsk[summary.reason]}</p>
          <Button size="sm" variant="outline" className="self-start bg-background" disabled={!writable || busy}
            onClick={() => void run(() => taskControls.closeAttention(binding))}>
            {summary.reason === 'uncertain_effect' ? '我已核对，关闭提醒' : '知道了，关闭提醒'}
          </Button>
        </div>
      )}
      {/* The row's title is the first line, cut to fit; a short one-line instruction is already all there. */}
      {(content.trim() !== firstLine(content) || content.trim().length > 40) && <Quote>{content}</Quote>}
      <p className="text-xs text-subtle-foreground">{meta.join(' · ')}</p>
      {active && <TaskActivity binding={binding} />}
      {summary.resultId && <TaskResult resultId={summary.resultId} />}
      {read.status === 'failed' && !detail && <p className="text-xs text-subtle-foreground" role="status">暂时读不到任务的完整指令，显示的是摘要。</p>}
      <div className="flex flex-wrap gap-2">
        {active && (
          <Button size="sm" variant="outline" disabled={!writable || busy || summary.cancelRequested} onClick={() => void run(() => taskControls.cancel(binding))}>
            {summary.cancelRequested ? '正在停止…' : '停止任务'}
          </Button>
        )}
        {isStopped(summary) && detail && (
          <Button size="sm" variant="outline" disabled={!writable} onClick={() => retry(detail)}>再试一次</Button>
        )}
        {openConversation && <Button size="sm" variant="ghost" className="text-subtle-foreground" onClick={openConversation}>打开对话</Button>}
      </div>
    </div>
  );
}

/** The task's live work, read from its own activity stream while the row is open. */
function TaskActivity({ binding }: { binding: TaskBinding }) {
  const [activity, setActivity] = useState<ActivityState | null>(null);
  useEffect(
    () => watchActivity(bridge().capabilities, binding.taskId, setActivity, () => bridge().execution.attachTask(binding)),
    [binding.taskId, binding.conversationId],
  );
  if (!activity?.projection && activity?.phase !== 'stale') return <p className="text-xs text-subtle-foreground" role="status">正在连接任务的工作过程…</p>;
  return <div className="flex flex-col gap-3"><ActivityTrace activity={activity} /></div>;
}

/** The saved answer: plain selectable text, never markup. */
function TaskResult({ resultId }: { resultId: string }) {
  const [read, reload] = useBridgeRead(wivyn => wivyn.proactive.result({ resultId }), { deps: [resultId] });
  if (read.status === 'loading') return <p className="text-xs text-subtle-foreground" role="status">正在读取结果…</p>;
  if (read.status === 'failed') {
    return <p className="text-xs text-subtle-foreground">暂时读不到结果。<Button variant="link" size="xs" className="h-auto px-0" onClick={reload}>重试</Button></p>;
  }
  const { answer, sources, sourcesKnown } = read.value;
  return (
    <section aria-label="任务结果" className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-subtle-foreground">结果</h3>
      <div className="max-h-96 overflow-y-auto rounded-md bg-background px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap select-text">{answer || '（结果为空）'}</div>
      {!sourcesKnown ? <p className="text-xs text-subtle-foreground">来源未记录。</p> : sources.length > 0 && (
        <ul aria-label="来源" className="flex flex-col gap-0.5 text-xs text-subtle-foreground">
          {sources.map((source, i) => (
            <li key={i} className="truncate select-text">{source.kind === 'web' ? `${source.label} · ${source.url}` : '一次文件 Action'}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
