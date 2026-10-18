import type { ProactiveClient, PublicPage, TaskBinding, TaskLifecycle, TaskSummary } from '@wivyn/contracts';

type CloseInput = Parameters<ProactiveClient['closeAttention']>[0];
export type AttentionOperation = { input: CloseInput; status: 'saving' | 'unknown' | 'refused' | 'confirmed'; message: string };
const same = (a: TaskBinding | null, b: TaskBinding) => a?.taskId === b.taskId && a.conversationId === b.conversationId;
const key = (binding: TaskBinding) => binding.conversationId + '/' + binding.taskId;
const summaryState = ({ preview: _preview, ...value }: TaskSummary) => value;
function matchesSummary(detail: TaskLifecycle, summary: TaskSummary) {
  const { task, ...lifecycle } = detail; const value = { ...lifecycle, ...task };
  return Object.entries(summaryState(summary)).every(([field, data]) => JSON.stringify(data) === JSON.stringify(value[field as keyof typeof value]));
}
/** Window-only operations outlive panels. Only explicit actions send mutations. */
export function createAttentionSession(client: Pick<ProactiveClient, 'closeAttention'>) {
  const operations = new Map<string, AttentionOperation>();
  const closed = new Map<string, Pick<TaskSummary, 'status' | 'reason' | 'resultId'> & { at: string }>();
  const acknowledged = new Set<string>();
  const versions = new Map<string, number>();
  const listeners = new Set<() => void>();
  const notify = (origin: string) => { versions.set(origin, (versions.get(origin) ?? 0) + 1); for (const listener of listeners) listener(); };
  return {
    get(conversationId: string) { return operations.get(conversationId); },
    historyVersion(origin: string) { return versions.get(origin) ?? 0; },
    closedAt(binding: TaskBinding) { return closed.get(key(binding))?.at; },
    awaitingProof(binding: TaskBinding) { return acknowledged.has(key(binding)) && !closed.has(key(binding)); },
    protectPage(page: PublicPage<TaskSummary>): PublicPage<TaskSummary> {
      // Only immutable closed-attention facts survive reads/selection. Other mutable fields stay page-owned.
      return { ...page, items: page.items.map(row => { const proof = closed.get(key(row)); return proof ? { ...row, status: proof.status, reason: proof.reason, resultId: proof.resultId, attentionClosedAt: proof.at } : row; }) };
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    observe(value: TaskLifecycle) {
      const origin = value.task.conversationId;
      let changed = false;
      if (value.attentionClosedAt && !closed.has(key(value.task))) { closed.set(key(value.task), { at: value.attentionClosedAt, status: value.task.status, reason: value.task.reason, resultId: value.resultId }); changed = true; }
      const op = operations.get(origin);
      if (op && op.status !== 'saving' && same(op.input, value.task) && value.attentionClosedAt && op.status !== 'confirmed') {
        operations.set(value.task.conversationId, { ...op, status: 'confirmed', message: 'The Engine records the attention check as closed. The uncertain outcome is retained.' });
        changed = true;
      }
      if (changed) notify(origin);
    },
    async send(input: CloseInput) {
      const prior = operations.get(input.conversationId);
      if (prior && (prior.status === 'saving' || (!same(prior.input, input) && prior.status !== 'confirmed') || (same(prior.input, input) && prior.input.requestId !== input.requestId))) return;
      operations.set(input.conversationId, { input: { ...input }, status: 'saving', message: 'Requesting stopped proof and checking related Actions…' }); notify(input.conversationId);
      try {
        await client.closeAttention(input);
        acknowledged.add(key(input));
        operations.set(input.conversationId, { input: { ...input }, status: 'confirmed', message: 'Closure recorded. Refresh the exact detail to inspect its authoritative closure time. External effects are not undone.' });
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const refused = ['not_stopped', 'not_found', 'conflict', 'policy_denied', 'invalid_input'].includes(code);
        operations.set(input.conversationId, { input: { ...input }, status: refused ? 'refused' : 'unknown', message: code === 'not_stopped'
          ? 'The Engine could not verify stopped execution or resolved related Actions. The check remains unclosed and its slot occupied. Inspect effects and resolve Actions through their existing review. If native work has not finished stopping, quit and reopen Wivyn, refresh this exact task, then explicitly retry closure. Closure never approves or resumes an Action.'
          : refused ? 'The Engine refused this attention closure. Refresh the exact target; closure has not been established.'
          : 'Closure reply unknown. The original target and request identity are retained in this window. Read authoritative state before explicitly retrying the same operation.' });
      }
      notify(input.conversationId);
    },
  };
}
export type AttentionSession = ReturnType<typeof createAttentionSession>;
export type TaskDetailState = { binding: TaskBinding | null; detail: TaskLifecycle | null; status: 'idle' | 'loading' | 'ready' | 'unavailable'; connected: boolean };
export const initialTaskDetail: TaskDetailState = { binding: null, detail: null, status: 'idle', connected: true };
export function createTaskDetail(client: Pick<ProactiveClient, 'task'>, session: AttentionSession, publish: (value: TaskDetailState) => void) {
  let state = initialTaskDetail;
  let generation = 0; let mounted = true;
  let observedSummary: TaskSummary | null = null;
  const emit = (patch: Partial<TaskDetailState>) => { state = { ...state, ...patch }; if (mounted) publish(state); };
  async function refresh() {
    if (!mounted || !state.binding || !state.connected) return;
    const binding = { ...state.binding }; const version = ++generation;
    emit({ status: 'loading' });
    try {
      const detail = await client.task(binding);
      if (!mounted || version !== generation || !state.connected) return;
      if (!same(detail.task, binding) || (session.closedAt(binding) && detail.attentionClosedAt !== session.closedAt(binding))) throw new Error('unavailable');
      emit({ detail, status: 'ready' }); session.observe(detail);
    } catch { if (mounted && version === generation) emit({ status: 'unavailable' }); }
  }
  let previous: AttentionOperation | undefined;
  const unsubscribe = session.subscribe(() => {
    if (!state.binding) return;
    const op = session.get(state.binding.conversationId);
    if (op === previous) return;
    previous = op;
    if (!op || !same(state.binding, op.input)) return;
    if (op.status === 'confirmed' && state.status === 'ready' && state.detail?.attentionClosedAt) return;
    generation++; observedSummary = null;
    if (op.status === 'saving') emit({ status: 'loading' });
    else void refresh();
  });
  return {
    state: () => state,
    async select(binding: TaskBinding) {
      generation++; observedSummary = null;
      // Reconciliation may supply a retained closure input. task_detail accepts only this public binding.
      emit({ binding: { taskId: binding.taskId, conversationId: binding.conversationId }, detail: null, status: 'idle' });
      await refresh();
    },
    refresh,
    async observeSummary(value: TaskSummary) {
      if (!mounted || !state.connected || !same(state.binding, value)) return;
      if (observedSummary && JSON.stringify(summaryState(observedSummary)) === JSON.stringify(summaryState(value))) return;
      observedSummary = value;
      if (state.detail && matchesSummary(state.detail, value)) return;
      // A newer page can supersede a selected detail, including a read still in flight.
      generation++; emit({ status: 'unavailable' });
      await refresh();
    },
    connection(connected: boolean) { if (state.connected === connected) return; generation++; emit({ connected, status: state.detail ? 'unavailable' : 'idle' }); },
    async close(expected: TaskBinding) {
      const { detail, binding } = state;
      if (!mounted || !state.connected || state.status !== 'ready' || !binding || !same(binding, expected) || !detail || detail.task.status !== 'needs_attention' || detail.attentionClosedAt) return;
      const op = session.get(binding.conversationId);
      if (op && op.status !== 'confirmed') return;
      await session.send({ ...binding, requestId: crypto.randomUUID() });
    },
    async retry() {
      const binding = state.binding; if (!mounted || !state.connected || state.status !== 'ready' || !binding || !state.detail || state.detail.attentionClosedAt) return;
      const op = session.get(binding.conversationId);
      if (!op || !same(binding, op.input) || !['unknown', 'refused'].includes(op.status)) return;
      await session.send(op.input);
    },
    dispose() { mounted = false; generation++; unsubscribe(); },
  };
}
