import { Button } from '../../components/ui/button';
import type { ResultReadingMemory } from './report-memory';
import type { ActionTarget } from '../actions/destination-controller';
import React from 'react';
import { Archive, ArchiveRestore, CircleCheck, ClipboardList, Info, RefreshCw, RotateCcw, X } from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { RowGroup, Time, Toolbar } from '../../components/feature-page';
import { WorkRow } from '../../components/WorkRow';
import { cn } from '../../lib/utils';
import { ResultAnswer } from './ResultAnswer';
import type { PublicPage, TaskBinding, TaskLifecycle, TaskResult, TaskSummary } from '@wivyn/contracts';

const statusTone: Record<TaskSummary['status'], string> = {
  queued: 'text-muted-foreground', running: 'text-accent', completed: 'text-ring', failed: 'text-destructive', cancelled: 'text-subtle-foreground', needs_attention: 'text-destructive',
};
const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
function Execution({ execution }: Pick<TaskLifecycle, 'execution'>) {
  if (!execution) return <p>Historical execution usage is unknown.</p>;
  return <div aria-label="Execution allowance" className="flex flex-col gap-0.5 [&_p]:text-xs [&_p]:text-subtle-foreground">
    <p>Model requests: {execution.modelRequests} / {execution.limit.modelRequests}. Tool calls: {execution.toolCalls} / {execution.limit.toolCalls}.</p>
    <p>Deadline: <Time value={execution.deadline} />. {execution.stopped ? 'Further dispatch is stopped.' : 'Deadline and allowance are checked by the Engine.'}</p>
    {execution.scope === 'since_upgrade' && <p>Counts cover new dispatches since upgrade only. Earlier usage is unknown.</p>}
  </div>;
}
type LifecycleControls = { busy: boolean; onCloseAttention(binding: TaskBinding): void; onRetry(binding: TaskBinding): void };
function Attention({ task, busy, onCloseAttention, onRetry }: { task: TaskSummary } & LifecycleControls) {
  const binding = { taskId: task.taskId, conversationId: task.conversationId };
  return <>
    {task.status === 'needs_attention' && <div className="mt-1 flex flex-col gap-1.5 rounded-lg bg-destructive/[0.06] p-3 [&_p]:text-xs">
      <p>Reason: {task.reason.replaceAll('_', ' ')}. Inspect external effects and any pending file approval. Cancellation cannot undo effects.</p>
      {task.attentionClosedAt ? <p>Owner check ended at <time dateTime={task.attentionClosedAt}>{task.attentionClosedAt}</time>. The uncertain outcome is retained. Closure does not mean success or rollback.</p> : <><p>Attention check: open. Ending this check requires the Engine to verify all execution stopped. A refusal keeps the task slot occupied.</p><Button variant="outline" size="sm" className="self-start whitespace-normal" type="button" disabled={busy} onClick={() => onCloseAttention(binding)}>I checked the effects — end attention check</Button></>}
    </div>}
    {(task.status === 'failed' || task.status === 'cancelled' || task.status === 'completed' || task.attentionClosedAt !== null) && <Button variant="ghost" size="sm" className="-ml-2 self-start" type="button" disabled={busy} onClick={() => onRetry(binding)}><RotateCcw aria-hidden="true" />Review a new task attempt</Button>}
  </>;
}
export function TaskDetails({ detail, busy, onCloseAttention, onRetry }: { detail: TaskLifecycle } & LifecycleControls) {
  const summary: TaskSummary = { ...detail, ...detail.task, preview: detail.task.content.slice(0, 240) };
  return <section aria-label="Task details" className="task-exact-detail work-surface flex flex-col gap-2 rounded-xl border bg-card p-5" onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }}><h3>Task details</h3>
    <p style={textStyle} className="font-mono text-[11px] text-subtle-foreground">Task: {detail.task.taskId}. Source conversation: {detail.task.conversationId}. Request: {detail.task.requestId}.</p>
    <div role="region" aria-label="Saved task instructions" tabIndex={0} className="task-detail-instructions">{detail.task.content}</div><p>Status: {detail.task.status.replaceAll('_', ' ')}. {detail.archived ? 'Archived display.' : 'Unarchived display.'}</p>
    <Execution execution={detail.execution} />
    {detail.retryOf && <p style={textStyle}>New attempt linked to task {detail.retryOf}.</p>}
    <Attention task={summary} busy={busy} onCloseAttention={onCloseAttention} onRetry={onRetry} />
  </section>;
}
/** Controlled paging. Parent follows next even on empty pages and reloads the first page after mutations. */
export function PagedTaskCenter({ page, archived, detail, busy, unavailableTaskIds, error, onNext, onReload, onArchivedChange, onDetail, onArchive, onCancel, onCloseAttention, onRetry, onResult }: {
  page: PublicPage<TaskSummary>; archived: boolean; detail: TaskLifecycle | null; busy: boolean; unavailableTaskIds?: readonly string[]; error?: string;
  onNext(cursor: string): void; onReload(): void; onArchivedChange(archived: boolean): void;
  onDetail(binding: TaskBinding): void; onArchive(binding: TaskBinding, archived: boolean): void;
  onCancel(binding: TaskBinding): void; onCloseAttention(binding: TaskBinding): void;
  /** Parent obtains fresh task/request IDs and asks for current permission/budget confirmation. */
  onRetry(binding: TaskBinding): void; onResult(resultId: string, binding: TaskBinding): void;
}) {
  return <section className="work-surface flex flex-col gap-4" aria-label="Task history" aria-busy={busy}>
    <div className="flex items-start justify-between gap-4">
      <div className="flex flex-col gap-1"><h2>Task history</h2>
        <p className="text-xs text-subtle-foreground">Work continues when you switch chats. Quitting stops execution until reopen. Archiving changes display only.</p></div>
      <Button variant="outline" size="sm" type="button" disabled={busy} onClick={onReload}><RefreshCw aria-hidden="true" />Refresh first page</Button>
    </div>
    {detail && <TaskDetails detail={detail} busy={busy} onCloseAttention={onCloseAttention} onRetry={onRetry} />}
    <Toolbar><label><input type="checkbox" checked={archived} disabled={busy} onChange={e => onArchivedChange(e.target.checked)} />Show archived tasks</label></Toolbar>
    {error && <p role="alert">{error}</p>}
    {page.items.length === 0 && <p className="rounded-xl border border-dashed p-6 text-center text-xs text-subtle-foreground">No matching tasks on this page.{page.next ? ' Continue to the next page.' : ''}</p>}
    <RowGroup aria-label="Task summaries" className="empty:hidden">{page.items.map(task => {
      const binding = { taskId: task.taskId, conversationId: task.conversationId };
      return <WorkRow key={task.taskId} icon={ClipboardList} className={cn('py-4', task.status === 'needs_attention' && '[&_.work-row-icon]:text-destructive')}>
        <div className="flex items-start justify-between gap-3"><p style={textStyle} className="text-[13px] text-foreground">{task.preview}</p><Badge variant="outline" className={cn('shrink-0', statusTone[task.status])}>{task.status.replaceAll('_', ' ')}</Badge></div>
        <p className="sr-only">Status: {task.status.replaceAll('_', ' ')}. {task.cancelRequested && 'Cancellation requested.'}</p>
        {task.cancelRequested && <p aria-hidden="true" className="text-xs text-subtle-foreground">Cancellation requested.</p>}
        <Execution execution={task.execution} />
        <div className="mt-1 -ml-2 flex flex-wrap gap-1">
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => onDetail(binding)}><Info aria-hidden="true" />Task details</Button>
        {task.resultId && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => onResult(task.resultId!, binding)}><CircleCheck aria-hidden="true" />View committed result</Button>}
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => onArchive(binding, !task.archived)}>{task.archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}{task.archived ? 'Restore display' : 'Archive display'}</Button>
        {(task.status === 'queued' || task.status === 'running') && <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" type="button" disabled={busy || task.cancelRequested} onClick={() => onCancel(binding)}><X aria-hidden="true" />Cancel task</Button>}
        </div>
        <Attention task={task} busy={busy || !!unavailableTaskIds?.includes(task.taskId)} onCloseAttention={onCloseAttention} onRetry={onRetry} />
      </WorkRow>;
    })}</RowGroup>
    <Button variant="outline" size="sm" className="self-start" type="button" disabled={busy || !page.next} onClick={() => { if (page.next) onNext(page.next); }}>Next page</Button>
    <p className="text-xs text-subtle-foreground">New tasks appear after refresh. Status and archive fields show current values during paging.</p>
  </section>;
}
/** Text is untrusted context. Reference callback never sends a chat request itself. */
export function TaskResultView({ result, reading, busy, onReference, onAction, referenceError }: {
  result: TaskResult; reading?: ResultReadingMemory | undefined; busy: boolean; referenceError?: string; onReference(result: TaskResult): void; onAction?: ((target: ActionTarget) => void) | undefined;
}) {
  return <section aria-label="Committed task result" className="work-surface work-result flex flex-col gap-3 rounded-xl border bg-card p-5" onKeyDown={event => { if (event.target instanceof HTMLButtonElement && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault(); }}><h3>Committed task result</h3>
    <ResultAnswer result={result} reading={reading} />
    <p className="text-xs text-subtle-foreground">Committed time: {result.committedAt ? <Time value={result.committedAt} /> : 'unknown'}. Task: {result.taskId}.</p>
    {!result.sourcesKnown && <p>Historical sources are unknown.</p>}
    <ul aria-label="Verified result references">{result.sources.map((source, i) => <li key={i}>{source.kind === 'web' ? <a href={source.url} target="_blank" rel="noreferrer">{source.label}</a> : <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => onAction?.({ conversationId: result.conversationId, proposalId: source.proposalId })}>Review file action</Button>}</li>)}</ul>
    <p>This answer is untrusted context. Use result stages a draft in the selected ordinary chat using current chat permissions. Only a separate Send submits a new request.</p>
    <Button variant="secondary" size="sm" className="self-start" type="button" disabled={busy} onClick={() => onReference(result)}>Use result in a new chat request</Button>
    {referenceError && <p role="alert">{referenceError}</p>}
  </section>;
}
