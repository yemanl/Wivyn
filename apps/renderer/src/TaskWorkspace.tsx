import { CapabilityActivity } from './Activity';
import { useEffect, useRef, useState } from 'react';
import type { PublicPage, TaskSummary, TaskLifecycle, TaskResult, TaskBinding, ProactiveClient } from '@wivyn/contracts';
import { DEFAULT_EXECUTION_BUDGET, ProactiveErrorSchema } from '@wivyn/contracts';
import { createResultLookup } from './features/tasks/result-lookup';
import type { ResultLookupState } from './features/tasks/result-lookup';
import { PagedTaskCenter, TaskResultView } from './features/tasks/TaskHistory';

type Attempt = Parameters<ProactiveClient['admit']>[0];
const attempts = new Map<string, Attempt>();
const drafts = new Map<string, string>();
export function TaskWorkspace({ conversationId, target, onReference, onAction }: {
  conversationId: string; target?: TaskBinding; onReference?(result: TaskResult): void; onAction?(): void;
}) {
  const client = window.wivyn.proactive;
  const [page, setPage] = useState<PublicPage<TaskSummary>>({ items: [], next: null });
  const [detail, setDetail] = useState<TaskLifecycle | null>(null);
  const [resultState, setResultState] = useState<ResultLookupState>({ status: 'idle', result: null });
  const [resultLookup] = useState(() => createResultLookup(resultId => client.result({ resultId }), setResultState));
  const result = resultState.result;
  const [archived, setArchived] = useState(false);
  const [content, setContent] = useState(drafts.get(conversationId) ?? '');
  const [attempt, setAttempt] = useState(attempts.get(conversationId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const query = useRef<{ cursor?: string; archived: boolean }>({ archived: false });
  const mutating = useRef(false);
  const alive = useRef(true);
  const revision = useRef(0);
  const retry = useRef<(() => Promise<unknown>) | null>(null);
  async function reload(cursor?: string, filter = archived) {
    query.current = { archived: filter, ...(cursor ? { cursor } : {}) };
    const version = ++revision.current;
    const value = await client.tasks({ conversationId, archived: filter, limit: 16, ...(cursor ? { cursor } : {}) });
    if (alive.current && version === revision.current) setPage(value);
  }
  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { if (!mutating.current) await reload(query.current.cursor, query.current.archived); } catch { if (alive.current) setError('Could not read task history.'); }
      if (alive.current) timer = setTimeout(() => void tick(), 750);
    };
    void tick();
    return () => { alive.current = false; revision.current++; resultLookup.invalidate(); clearTimeout(timer); };
  }, [conversationId]);
  useEffect(() => {
    if (!target) return;
    setDetail(null);
    let stopped = false;
    void client.task(target).then(value => { if (!stopped) setDetail(value); }).catch(() => { if (!stopped) setError('Could not read the selected task.'); });
    return () => { stopped = true; };
  }, [target?.conversationId, target?.taskId]);
  async function confirm(value: Attempt) {
    try { await client.admit(value); }
    catch (error) {
      const failure = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
      if (failure.success && !['runtime_unavailable', 'corrupt_store'].includes(failure.data)) {
        try { await client.task({ taskId: value.taskId, conversationId: value.conversationId }); }
        catch (lookupError) {
          if (lookupError instanceof Error && lookupError.message === 'not_found') {
            attempts.delete(conversationId); retry.current = null;
          }
        }
      }
      throw error;
    }
    attempts.delete(conversationId); drafts.delete(conversationId);
    if (alive.current) { setAttempt(undefined); setContent(''); }
  }
  async function run(operation: () => Promise<unknown>, refresh = false) {
    if (mutating.current) return;
    mutating.current = true; revision.current++;
    setBusy(true); setError(''); retry.current = operation;
    try { await operation(); retry.current = null; if (alive.current && refresh) await reload(); }
    catch {
      if (alive.current) setError(retry.current ? 'Reply unavailable. Refresh authoritative state or retry the original operation with the same identity.' : 'The Engine did not accept this task. Cancel review to edit the retained draft and review current permissions.');
    }
    finally { mutating.current = false; if (alive.current) setBusy(false); }
  }
  async function reviewRetry(binding: { taskId: string; conversationId: string }) {
    if (attempts.has(conversationId)) { setError('Resolve the retained task admission before reviewing another attempt.'); return; }
    const original = await client.task(binding);
    if (!alive.current) return;
    const capabilities = await client.capabilities();
    if (!alive.current) return;
    setAttempt({ capabilities, taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId, content: original.task.content, budget: { ...DEFAULT_EXECUTION_BUDGET }, retryOf: original.task.taskId });
  }
  return <>
    <section aria-label="Background tasks"><h2>Background tasks</h2>
      {target && <p>Task source conversation: {target.conversationId}. Task: {target.taskId}.</p>}
      <p>Review instructions and allowance before creating a hidden task. Current owner grants apply; file publication still needs exact approval.</p>
      <label>Task instructions<textarea value={content} maxLength={8000} disabled={!!attempt || busy} onChange={e => { setContent(e.target.value); drafts.set(conversationId, e.target.value); }} /></label>
      <button type="button" disabled={busy || !!attempt || !content.trim()} onClick={() => void run(async () => { const capabilities = await client.capabilities(); if (alive.current) setAttempt({ capabilities, taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId, content: content.trim(), budget: { ...DEFAULT_EXECUTION_BUDGET }, retryOf: null }); })}>Review task</button>
      {attempt && <section aria-label="Confirm task allowance"><h3>Confirm new task</h3><p style={{ whiteSpace: 'pre-wrap' }}>{attempt.content}</p>
        <p>{attempt.budget.modelRequests} model requests; {attempt.budget.toolCalls} tool executions; {attempt.budget.durationMs / 1000} seconds. Counters survive restart.</p>
        <p>Tools: {attempt.capabilities.map(c => c.label).join(', ') || 'None'}. New grants are not inherited.</p>
        {attempt.retryOf && <p>A new identity is linked to the earlier attempt. Uncertain operations are not replayed.</p>}
        <button type="button" disabled={busy} onClick={() => {
          attempts.set(conversationId, attempt);
          void run(() => confirm(attempt), true);
        }}>Confirm and create task</button>
        <button type="button" disabled={busy || attempts.has(conversationId)} onClick={() => setAttempt(undefined)}>Cancel review</button>
      </section>}
    </section>
    {retry.current && error && <button type="button" disabled={busy} onClick={() => void run(retry.current!)}>Retry original task operation</button>}
    {page.items.filter(t => t.status === 'running' || t.status === 'queued').slice(0, 4).map(t => <section key={t.taskId} aria-label="Task activity"><CapabilityActivity conversationId={conversationId} taskId={t.taskId} /></section>)}
    <PagedTaskCenter page={page} archived={archived} detail={detail} busy={busy} error={error}
      onNext={cursor => void run(() => reload(cursor))} onReload={() => void run(() => reload())}
      onArchivedChange={value => { setArchived(value); void run(() => reload(undefined, value)); }}
      onDetail={binding => void run(async () => { const value = await client.task(binding); if (alive.current) setDetail(value); })}
      onArchive={(binding, value) => void run(() => client.archive({ ...binding, archived: value }), true)}
      onCancel={binding => void run(() => window.wivyn.execution.tasks.cancel(binding), true)}
      onCloseAttention={binding => { const input = { ...binding, requestId: crypto.randomUUID() }; void run(() => client.closeAttention(input), true); }}
      onRetry={binding => void run(() => reviewRetry(binding))}
      onResult={(resultId, binding) => void run(() => resultLookup.load({ resultId, ...binding }))} />
    {resultState.status === 'loading' && <p role="status">Loading selected result…</p>}
    {resultState.status === 'unavailable' && <p role="alert">Committed result unavailable. Refresh authoritative Engine state.</p>}
    {result && <TaskResultView result={result} busy={busy} onReference={value => { if (onReference) onReference(value); else setError('Open Routines & inbox → Tasks to continue in the current chat.'); }} onAction={() => onAction?.()} />}
  </>;
}
