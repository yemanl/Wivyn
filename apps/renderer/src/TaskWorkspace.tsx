import { Button } from './components/ui/button';
import { Textarea } from './components/ui/textarea';
import { ConfirmationAction } from './components/ai-elements/confirmation';
import { OwnerConfirmation, confirmationAnswers } from './components/OwnerConfirmation';
import { createTaskReportMemory, restoreTaskReport } from './features/tasks/report-memory';
import type { TaskReportMemory } from './features/tasks/report-memory';
import { refuseResult } from './features/tasks/result-staging';
import type { StageResult } from './features/tasks/result-staging';
import type { ActionTarget } from './features/actions/destination-controller';
import { createConfirmationRecovery } from './features/tasks/confirmation-recovery';
import { TaskConfirmationRecovery } from './features/tasks/TaskConfirmationRecovery';
import { CapabilityActivity } from './Activity';
import React, { useEffect, useLayoutEffect, useRef, useState, useId, useCallback } from 'react';
import { captureActionSource } from './features/actions/action-source';
import type { ActionSource } from './features/actions/action-source';
import type { PublicPage, TaskSummary, TaskBinding, ProactiveClient } from '@wivyn/contracts';
import { createManualConfiguration } from './features/tasks/manual-configuration';
import type { ManualConfigurationState } from './features/tasks/manual-configuration';
import { ManualTaskConfiguration } from './features/tasks/ManualTaskConfiguration';
import { DEFAULT_EXECUTION_BUDGET } from '@wivyn/contracts';
import { createResultLookup } from './features/tasks/result-lookup';
import type { ResultLookupState } from './features/tasks/result-lookup';
import { PagedTaskCenter, TaskResultView, TaskDetails } from './features/tasks/TaskHistory';

import { createTaskAdmissions } from './features/tasks/admission-recovery';
import { createAttentionSession, createTaskDetail, initialTaskDetail } from './features/tasks/attention-controller';

const recoverySessions = new WeakMap<ProactiveClient, ReturnType<typeof createConfirmationRecovery>>();
const attentionSessions = new WeakMap<ProactiveClient, ReturnType<typeof createAttentionSession>>();
const admissionSessions = new WeakMap<ProactiveClient, ReturnType<typeof createTaskAdmissions>>();
type Attempt = Parameters<ProactiveClient['admit']>[0];
type ContinuationFocus = { version: number; binding: TaskBinding; initiator: HTMLElement | null; outcome: 'pending' | 'configuration' | 'lookup_failed' };
const drafts = new Map<string, string>();
const configurations = new WeakMap<ProactiveClient, Map<string, ManualConfigurationState>>();
function TaskWorkspaceView({ conversationId, reportMemory: suppliedReportMemory, target, targetNavigation = 0, connected = true, client = window.wivyn.proactive, onReference, onAction, onNavigate }: {
  conversationId: string; reportMemory?: TaskReportMemory | undefined; target?: TaskBinding; targetNavigation?: number; connected?: boolean; client?: ProactiveClient; onReference?: StageResult | undefined; onNavigate?(): void; onAction?: ((target: ActionTarget) => void) | undefined;
}) {
  const instructionsId = useId();
  const selectedTaskRegion = useRef<HTMLElement>(null);
  const targetSource = useRef<ActionSource | null>(null);
  const [admissions] = useState(() => {
    let value = admissionSessions.get(client);
    if (!value) { value = createTaskAdmissions(client, (proof, cleanupError) => recoverySessions.get(client)?.recordAdmitted(proof, cleanupError)); admissionSessions.set(client, value); }
    return value;
  });
  function retainedAdmissionMessage(origin: string) {
    const retained = admissions.get(origin);
    return retained && admissions.verified(retained)
      ? `The exact task was admitted. Task: ${retained.taskId}. Source conversation: ${retained.conversationId}. Local confirmation cleanup is unresolved. Inspect retained confirmations for cleanup status; do not submit this admission again.`
      : 'Reply unavailable. The original confirmed admission is retained; inspect saved confirmations and reconcile the exact review before any retry.';
  }
  const [recovery] = useState(() => {
    if (!client.confirmations) return null;
    let value = recoverySessions.get(client);
    if (!value) { value = createConfirmationRecovery(client.confirmations, outcome => admissions.resolve(outcome.input, outcome.admitted)); recoverySessions.set(client, value); }
    return value;
  });
  const [, updateRecovery] = useState(0);
  useEffect(() => {
    admissions.connection(connected);
    if (!recovery) return;
    const unsubscribe = recovery.subscribe(() => {
      updateRecovery(n => n + 1);
    });
    recovery.connection(connected); if (connected) void recovery.refresh();
    return () => { unsubscribe(); recovery.connection(false); admissions.connection(false); };
  }, [recovery, connected]);
  const [page, setPage] = useState<PublicPage<TaskSummary>>({ items: [], next: null });
  const [session] = useState(() => {
    let value = attentionSessions.get(client);
    if (!value) { value = createAttentionSession(client); attentionSessions.set(client, value); }
    return value;
  });
  const [detailState, setDetailState] = useState(initialTaskDetail);
  const [detailController] = useState(() => createTaskDetail(client, session, setDetailState));
  const [operation, setOperation] = useState(session.get(conversationId));
  const [admissionBusy, setAdmissionBusy] = useState(admissions.busy(conversationId));
  const detail = detailState.detail;
  const [reportMemory] = useState(() => suppliedReportMemory ?? createTaskReportMemory());
  const reportScope = JSON.stringify([conversationId, target?.conversationId, target?.taskId, targetNavigation]);
  const [resultState, setResultState] = useState<ResultLookupState>(() => restoreTaskReport(reportMemory, reportScope, conversationId));
  const restoredReport = useRef(resultState.status === 'ready');
  const [resultLookup] = useState(() => createResultLookup(resultId => client.result({ resultId }), value => { reportMemory.lookup = value; if (value.status !== 'ready') reportMemory.reading.current = null; setResultState(value); }, resultState));
  const result = resultState.result;
  const [referenceError, setReferenceError] = useState('');
  useEffect(() => { setReferenceError(''); }, [result?.resultId]);
  const [archived, setArchived] = useState(false);
  const [content, setContent] = useState(drafts.get(conversationId) ?? '');
  const currentContent = useRef(content); currentContent.current = content;
  const [configuration] = useState(() => createManualConfiguration(() => client.capabilities(), DEFAULT_EXECUTION_BUDGET, { conversationId, content: drafts.get(conversationId) ?? '', retryOf: null }, configurations.get(client)?.get(conversationId)));
  const [configurationState, setConfigurationState] = useState(configuration.state());
  const ordinaryConfiguration = useRef(configuration.state());
  const continuationVersion = useRef(0);
  const reviewRegion = useRef<HTMLElement>(null);
  const configurationRegion = useRef<HTMLDivElement>(null);
  const capabilityRefresh = useRef<HTMLButtonElement>(null);
  const continuationCancel = useRef<HTMLButtonElement | null>(null);
  const returnConfigurationFocus = useRef<'review' | 'refresh' | null>(null);
  const continuationFocus = useRef<ContinuationFocus | null>(null);
  const operationRetry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // A deliberate move while either IPC read is pending retires the request,
    // even if that control later blurs back to body. Disabling the initiator
    // may itself return focus to body and must not count as an owner move.
    const moved = (event: FocusEvent) => {
      const pending = continuationFocus.current;
      if (pending && event.target !== document.body && event.target !== pending.initiator) continuationFocus.current = null;
    };
    document.addEventListener('focusin', moved);
    return () => { continuationFocus.current = null; document.removeEventListener('focusin', moved); };
  }, []);
  const captureReviewRegion = useCallback((node: HTMLElement | null) => {
    if (!node && reviewRegion.current?.contains(document.activeElement)) returnConfigurationFocus.current = 'review';
    reviewRegion.current = node;
  }, []);
  const captureContinuationCancel = useCallback((node: HTMLButtonElement | null) => {
    if (!node && continuationCancel.current === document.activeElement) returnConfigurationFocus.current = 'refresh';
    continuationCancel.current = node;
  }, []);
  useEffect(() => {
    const unsubscribe = configuration.subscribe(() => {
      const value = configuration.state(); setConfigurationState(value);
      if (!value.source.retryOf) {
        ordinaryConfiguration.current = value;
        let saved = configurations.get(client); if (!saved) { saved = new Map(); configurations.set(client, saved); }
        saved.set(conversationId, value);
      }
    });
    void configuration.refresh();
    return () => { continuationVersion.current++; continuationFocus.current = null; unsubscribe(); configuration.dispose(); };
  }, [configuration]);
  useEffect(() => {
    configuration.connection(connected);
    if (!connected) { continuationVersion.current++; continuationFocus.current = null; }
  }, [configuration, connected]);
  const [attempt, setAttempt] = useState(admissions.get(conversationId));
  useEffect(() => {
    if (attempt && !admissions.get(attempt.conversationId)) reviewRegion.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [attempt]);
  useEffect(() => {
    continuationVersion.current++; continuationFocus.current = null;
    if (configuration.state().source.retryOf && !configuration.state().review) {
      configuration.restore(ordinaryConfiguration.current, { conversationId, content, retryOf: null }); void configuration.refresh();
    }
  }, [target?.taskId, target?.conversationId, targetNavigation, detailState.binding?.taskId, detailState.binding?.conversationId]);
  const currentAttempt = useRef(attempt); currentAttempt.current = attempt;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(admissions.get(conversationId) ? retainedAdmissionMessage(conversationId) : '');
  const query = useRef<{ cursor?: string; archived: boolean }>({ archived: false });
  const mutating = useRef(false);
  const connection = useRef(connected); connection.current = connected;
  const previousConnection = useRef(connected);
  const alive = useRef(true);
  const revision = useRef(0);
  const retry = useRef<(() => Promise<unknown>) | null>(null);
  async function reload(cursor?: string, filter = archived) {
    if (!connection.current || session.get(conversationId)?.status === 'saving') return;
    query.current = { archived: filter, ...(cursor ? { cursor } : {}) };
    const version = ++revision.current; const epoch = session.historyVersion(conversationId);
    const current = () => alive.current && connection.current && version === revision.current && epoch === session.historyVersion(conversationId);
    try {
      const value = await client.tasks({ conversationId, archived: filter, limit: 16, ...(cursor ? { cursor } : {}) });
      if (!current()) return;
      const next = session.protectPage(value);
      const binding = detailController.state().binding;
      const selected = next.items.find(row => binding && row.taskId === binding.taskId && row.conversationId === binding.conversationId);
      if (selected) void detailController.observeSummary(selected);
      setPage(next);
    } catch (failure) { if (current()) throw failure; }
  }
  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try { if (connection.current && !mutating.current) await reload(query.current.cursor, query.current.archived); } catch { if (alive.current) setError('Could not read task history.'); }
      if (alive.current) timer = setTimeout(() => void tick(), 750);
    };
    void tick();
    return () => { alive.current = false; revision.current++; resultLookup.dispose(); clearTimeout(timer); };
  }, [conversationId]);
  useEffect(() => {
    const unsubscribe = session.subscribe(() => {
      if (!alive.current) return;
      revision.current++;
      const op = session.get(conversationId); setOperation(op);
      if (connection.current && !mutating.current && op?.status !== 'saving') {
        void reload(query.current.cursor, query.current.archived).catch(() => { if (alive.current) setError('Could not read task history.'); });
      }
    });
    const unsubscribeAdmission = admissions.subscribe(() => {
      if (!alive.current) return;
      setAdmissionBusy(admissions.busy(conversationId));
      if (recovery) void recovery.refresh();
      const original = currentAttempt.current;
      const retained = admissions.get(original?.conversationId ?? conversationId);
      const resolved = original && (admissions.accepted(original) || admissions.released(original));
      setAttempt(retained ?? (resolved ? undefined : original));
      if (resolved) {
        setError('');
        if (admissions.released(original)) { configuration.edit(); void configuration.refresh(); }
        else { configuration.restore(ordinaryConfiguration.current, { conversationId, content: currentContent.current, retryOf: null }); void configuration.refresh(); }
      }
    });
    return () => { unsubscribe(); unsubscribeAdmission(); detailController.dispose(); };
  }, [detailController, session, admissions, conversationId]);
  useEffect(() => { if (previousConnection.current !== connected) revision.current++; previousConnection.current = connected; detailController.connection(connected); if (!connected) resultLookup.suspend(); }, [connected, detailController]);
  useEffect(() => {
    targetSource.current = target && !restoredReport.current ? captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null) : null;
    return () => { targetSource.current?.dispose(); targetSource.current = null; };
  }, [target?.conversationId, target?.taskId, targetNavigation]);
  useEffect(() => { if (target) void detailController.select(target); }, [target?.conversationId, target?.taskId, targetNavigation, detailController]);
  useLayoutEffect(() => {
    const source = targetSource.current;
    if (!source) return;
    if (!connected) { source.dispose(); targetSource.current = null; return; }
    if (detailController.state() !== detailState || detailState.status !== 'ready' || !target || !detail || detail.task.taskId !== target.taskId || detail.task.conversationId !== target.conversationId) return;
    targetSource.current = null;
    // Reveal a new detail destination once; committed reports retain their own reader, and deliberate focus moves win.
    if (!source.finish() || detail.resultId) return;
    const node = selectedTaskRegion.current?.querySelector<HTMLElement>('[aria-label="Saved task instructions"]');
    const panel = node?.closest<HTMLElement>('.capability-manager');
    if (!node || !panel || node.closest('[hidden], [inert]')) return;
    const active = node.ownerDocument.activeElement;
    if (active && active !== node.ownerDocument.body && !node.contains(active)) return;
    const bounds = node.getBoundingClientRect(), viewport = panel.getBoundingClientRect();
    if (bounds.top < viewport.top) panel.scrollTop += bounds.top - viewport.top;
    else if (bounds.bottom > viewport.top + panel.clientHeight) panel.scrollTop += bounds.bottom - viewport.top - panel.clientHeight;
  }, [connected, detailState, detail, target?.conversationId, target?.taskId, targetNavigation, detailController]);
  // The accepted-navigation token changes even when the public task pair repeats.
  const openedTargetResult = useRef<ReturnType<typeof resultLookup.defer> | null>(null);
  useEffect(() => {
    reportMemory.scope = reportScope;
    // Back restores the exact last explicit report, even if it differs from a
    // saved task target. A genuinely new target/navigation still invalidates it.
    if (restoredReport.current) { restoredReport.current = false; openedTargetResult.current = null; return; }
    resultLookup.invalidate(); openedTargetResult.current = resultLookup.defer();
  }, [target?.conversationId, target?.taskId, targetNavigation, resultLookup]);
  useEffect(() => {
    // Explicit saved destination, independently authorized full detail. Never infer
    // an Action's origin from this binding: each clicked result keeps its own origin.
    // Earlier effects can select the same public task anew in this commit.
    // Wait for its current snapshot, even if the returned detail DTO is reused.
    if (detailController.state() !== detailState || !connected || !target || detailState.status !== 'ready' || !detail || detail.task.taskId !== target.taskId || detail.task.conversationId !== target.conversationId || !detail.resultId) return;
    // A history selection retires this earlier saved-target opening even if its
    // full detail arrives later, while the source is hidden behind Action review.
    void openedTargetResult.current?.({ ...target, resultId: detail.resultId });
  }, [connected, target?.conversationId, target?.taskId, targetNavigation, detailState, detail, detailController, resultLookup]);
  const locked = busy || admissionBusy || !connected || operation?.status === 'saving';
  const configurationDisabled = locked || !!admissions.get(configurationState.source.conversationId) || !!recovery?.blocked(configurationState.source.conversationId);
  // Retiring controls request focus at detachment. Wait for discovery/guards,
  // then recover only focus still on body; another focused control wins.
  useEffect(() => {
    if (!attempt && !configurationDisabled && returnConfigurationFocus.current && configurationState.status !== 'loading') {
      const preferred = returnConfigurationFocus.current; returnConfigurationFocus.current = null;
      if (document.activeElement === document.body) {
        const review = configurationRegion.current?.querySelector<HTMLButtonElement>('button[type="submit"]');
        const destination = preferred === 'refresh' || configurationState.status === 'unavailable'
          ? capabilityRefresh.current : review && !review.disabled ? review : document.getElementById(instructionsId);
        destination?.focus({ preventScroll: true });
      }
    }
  }, [attempt, configurationDisabled, configurationState.status]);
  // reviewRetry finishes inside run(), while the destination is still disabled.
  // Consume its exact request only after the rendered controls unlock.
  useEffect(() => {
    const pending = continuationFocus.current;
    if (!pending) return;
    if (!connected || pending.version !== continuationVersion.current || attempt) { continuationFocus.current = null; return; }
    if (locked) return;
    if (document.activeElement !== document.body && document.activeElement !== pending.initiator) { continuationFocus.current = null; return; }
    let destination: HTMLElement | null;
    if (pending.outcome === 'lookup_failed') {
      // No continuation was configured. Restore its enabled entry control, or
      // the explicit original-operation retry if that entry is no longer usable.
      destination = pending.initiator?.isConnected && pending.initiator.tabIndex >= 0 && !pending.initiator.matches(':disabled') ? pending.initiator : operationRetry.current;
    } else {
      const source = configurationState.source;
      if (pending.outcome !== 'configuration' || source.conversationId !== pending.binding.conversationId || source.retryOf !== pending.binding.taskId || configurationState.status === 'loading') { continuationFocus.current = null; return; }
      destination = continuationCancel.current;
    }
    if (!destination?.isConnected || destination.matches(':disabled')) return;
    continuationFocus.current = null;
    destination.focus({ preventScroll: true });
  }, [locked, connected, attempt, configurationState]);
  function closeAttention(binding: TaskBinding) {
    if (locked) return;
    if (detailState.binding?.taskId === binding.taskId && detailState.binding.conversationId === binding.conversationId) void detailController.close(binding);
    else void detailController.select(binding).then(() => detailController.close(binding));
  }
  async function confirm(value: Attempt) {
    try { await admissions.confirm(value); }
    catch (error) { if (recovery || !admissions.get(value.conversationId)) retry.current = null; throw error; }
    drafts.delete(value.conversationId);
    if (alive.current) { setAttempt(undefined); setContent(''); configuration.begin({ conversationId, content: '', retryOf: null }); void configuration.refresh(); }
  }
  async function run(operation: () => Promise<unknown>, refresh = false) {
    if (mutating.current || !connection.current || admissions.busy(conversationId)) return;
    mutating.current = true; revision.current++;
    setBusy(true); setError(''); retry.current = operation;
    try { await operation(); retry.current = null; if (alive.current && refresh) await reload(); }
    catch (failure) {
      if (alive.current && failure instanceof Error && failure.message === 'confirmation_not_attempted') setError('Task confirmation was not sent or saved: the retained-confirmation capacity or request-size limit was reached. Your draft remains editable. Resolve another retained confirmation or shorten the review before trying again.');
      else if (alive.current) setError(admissions.get(attempt?.conversationId ?? conversationId) ? retainedAdmissionMessage(attempt?.conversationId ?? conversationId) : retry.current ? 'Reply unavailable. Refresh authoritative state or retry the original operation with the same identity.' : 'The Engine did not accept this task. Cancel review to edit the retained draft and review current permissions.');
    }
    finally { mutating.current = false; if (alive.current) setBusy(false); }
  }
  async function reviewRetry(binding: { taskId: string; conversationId: string }) {
    if (admissions.get(binding.conversationId) || recovery?.blocked(binding.conversationId)) { setError('Resolve the retained task admission before reviewing another attempt.'); return; }
    const version = ++continuationVersion.current;
    const focusRequest: ContinuationFocus = { version, binding: { ...binding }, initiator: document.activeElement instanceof HTMLElement ? document.activeElement : null, outcome: 'pending' };
    continuationFocus.current = focusRequest; returnConfigurationFocus.current = null;
    const selection = detailController.state();
    let original: Awaited<ReturnType<ProactiveClient['task']>>;
    try {
      original = await client.task(binding);
      if (!alive.current || !connection.current || version !== continuationVersion.current || detailController.state() !== selection) return;
      if (original.task.taskId !== binding.taskId || original.task.conversationId !== binding.conversationId) throw new Error('not_found');
      if (original.task.status === 'needs_attention' && !original.attentionClosedAt) throw new Error('not_stopped');
    } catch (failure) {
      if (alive.current && connection.current && version === continuationVersion.current && detailController.state() === selection) focusRequest.outcome = 'lookup_failed';
      throw failure;
    }
    if (currentAttempt.current) return;
    configuration.begin({ conversationId: binding.conversationId, content: original.task.content, retryOf: original.task.taskId });
    await configuration.refresh();
    if (alive.current && connection.current && version === continuationVersion.current) focusRequest.outcome = 'configuration';
  }
  const displayedPage = session.protectPage(page);
  const unavailableTaskIds = [
    ...(detailState.status !== 'ready' && detailState.binding ? displayedPage.items.filter(row => row.taskId === detailState.binding!.taskId && row.status === 'needs_attention' && !row.attentionClosedAt).map(row => row.taskId) : []),
    ...displayedPage.items.filter(row => session.awaitingProof(row) && !row.attentionClosedAt).map(row => row.taskId),
  ];
  return <>
    {!connected && <p role="status">Engine connection unavailable. Loaded task history and results may be stale. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.</p>}
    {detailState.binding && <section ref={selectedTaskRegion} aria-label="Selected task state" style={{ overflowWrap: 'anywhere' }}>
      <p>Selected task: {detailState.binding.taskId}. Source conversation: {detailState.binding.conversationId}.</p>
      {detailState.status === 'loading' && <p role="status">Reading authoritative task detail…</p>}
      {(detailState.status === 'unavailable' || (detail && detailState.status !== 'ready') || !connected) && <p role="status">Current task detail unavailable. Loaded content is last confirmed and may be stale. Refresh the exact detail before another lifecycle decision.</p>}
      <Button variant="outline" size="sm" type="button" disabled={locked || detailState.status === 'loading'} onClick={() => void detailController.refresh()}>Refresh selected task detail</Button>
      {detail && <TaskDetails detail={detail} busy={locked || detailState.status !== 'ready' || (!!operation && operation.status !== 'confirmed')} onCloseAttention={closeAttention} onRetry={binding => void run(() => reviewRetry(binding))} />}
    </section>}
    {operation && <section className="work-surface" aria-label="Attention closure operation" style={{ overflowWrap: 'anywhere' }}>
      <p>Closure target: {operation.input.taskId}. Source conversation: {operation.input.conversationId}. Request: {operation.input.requestId}.</p>
      <p role={operation.status === 'unknown' || operation.status === 'refused' ? 'alert' : 'status'}>{operation.message}</p>
      {['unknown', 'refused'].includes(operation.status) && <>
        <Button variant="outline" size="sm" type="button" disabled={locked} onClick={() => void detailController.select(operation.input)}>Reconcile original attention closure</Button>
        <Button variant="outline" size="sm" type="button" disabled={locked || detailState.status !== 'ready' || detail?.task.taskId !== operation.input.taskId || !!detail?.attentionClosedAt} onClick={() => void detailController.retry()}>Retry original attention closure</Button>
      </>}
    </section>}
    {recovery && <TaskConfirmationRecovery controller={recovery} connected={connected} />}
    <section className="work-surface flex flex-col gap-4 rounded-xl border bg-card p-5" aria-label="Background tasks"><h2>Background tasks</h2>
      {target && <p>Task source conversation: {target.conversationId}. Task: {target.taskId}.</p>}
      <p className="-mt-2 text-xs text-subtle-foreground">Review instructions and allowance before creating a hidden task. Current owner grants apply; file publication still needs exact approval.</p>
      <label htmlFor={instructionsId} className="-mb-2 text-xs font-medium text-muted-foreground">Task instructions</label><Textarea id={instructionsId} value={configurationState.source.retryOf ? configurationState.source.content : content} maxLength={8000} disabled={!!attempt || locked || !!configurationState.source.retryOf} onChange={e => { setContent(e.target.value); drafts.set(conversationId, e.target.value); configuration.content(e.target.value); }} />
      {!attempt && <div ref={configurationRegion}>
        {configurationState.source.retryOf && <><p>Configure a separate new attempt. Source conversation: {configurationState.source.conversationId}. Earlier task: {configurationState.source.retryOf}. Original instructions are fixed.</p>
          <Button variant="outline" size="sm" ref={captureContinuationCancel} type="button" disabled={locked} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} onClick={() => { continuationVersion.current++; configuration.restore(ordinaryConfiguration.current, { conversationId, content, retryOf: null }); void configuration.refresh(); }}>Cancel new attempt</Button></>}
        <ManualTaskConfiguration refreshRef={capabilityRefresh} controller={configuration} state={configurationState} disabled={configurationDisabled} onReview={() => {
          if (locked || admissions.get(configurationState.source.conversationId) || recovery?.blocked(configurationState.source.conversationId)) return false;
          const value = configuration.review(); if (!value) return false;
          retry.current = null; setError(''); setAttempt(value); return true;
        }} />
      </div>}
      {attempt && <Button size="sm" className="self-start" type="button" disabled>Review task</Button>}
      {admissionBusy && <p role="status">Confirming the retained task admission…</p>}
      {attempt && <OwnerConfirmation approvalId={attempt.requestId} source="Task allowance" className="work-surface" ref={captureReviewRegion} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} aria-label="Confirm task allowance" style={{ overflowWrap: 'anywhere' }}><h3>Confirm new task</h3><p style={{ overflowWrap: 'anywhere' }}>Source conversation: {attempt.conversationId}. New task: {attempt.taskId}. New request: {attempt.requestId}.</p><p style={{ whiteSpace: 'pre-wrap' }}>{attempt.content}</p>
        <ul className="confirmation-effects"><li data-effect="+"><p>{attempt.budget.modelRequests} model requests; {attempt.budget.toolCalls} tool executions; {attempt.budget.durationMs} milliseconds. Counters survive restart.</p>
        <p>Tools: {attempt.capabilities.map(c => c.label).join(', ') || 'None'}. New grants are not inherited.</p>
        <ol aria-label="Ordered reviewed capabilities">{attempt.capabilities.map(c => <li key={c.id}>{c.label} ({c.id})</li>)}</ol>
        {attempt.retryOf && <p>A new identity is linked to the earlier attempt {attempt.retryOf}. Uncertain operations are not replayed.</p>}
        </li></ul>
        <div className={confirmationAnswers}><ConfirmationAction type="button" disabled={!connected} aria-disabled={locked || !!admissions.get(attempt.conversationId)} onClick={() => {
          if (!locked && !admissions.get(attempt.conversationId)) { continuationVersion.current++; void run(() => confirm(attempt), true); }
        }}>Confirm and create task</ConfirmationAction>
        <ConfirmationAction variant="outline" type="button" disabled={locked || !!admissions.get(attempt.conversationId)} onClick={() => { if (locked || admissions.get(attempt.conversationId)) return; continuationVersion.current++; setAttempt(undefined); configuration.edit(); void configuration.refresh(); }}>Edit configuration</ConfirmationAction>
        <ConfirmationAction variant="outline" type="button" disabled={locked || !!admissions.get(attempt.conversationId)} onClick={() => {
          if (locked || admissions.get(attempt.conversationId)) return;
          continuationVersion.current++; setAttempt(undefined); retry.current = null; setError('');
          if (attempt.retryOf) configuration.restore(ordinaryConfiguration.current, { conversationId, content, retryOf: null }); else configuration.edit();
          void configuration.refresh();
        }}>Cancel review</ConfirmationAction></div>
      </OwnerConfirmation>}
    </section>
    {retry.current && error && <Button variant="outline" size="sm" ref={operationRetry} type="button" disabled={locked} onClick={() => void run(retry.current!)}>Retry original task operation</Button>}
    {page.items.filter(t => t.status === 'running' || t.status === 'queued').slice(0, 4).map(t => <section key={t.taskId} aria-label="Task activity"><CapabilityActivity conversationId={conversationId} taskId={t.taskId} /></section>)}
    <PagedTaskCenter unavailableTaskIds={unavailableTaskIds} page={displayedPage} archived={archived} detail={null} busy={locked || operation?.status === 'unknown' || operation?.status === 'refused'} error={error || (!connected ? 'Could not read task history.' : '')}
      onNext={cursor => void run(() => reload(cursor))} onReload={() => void run(() => reload())}
      onArchivedChange={value => { setArchived(value); void run(() => reload(undefined, value)); }}
      onDetail={binding => { if (!locked) { onNavigate?.(); resultLookup.suspend(); void detailController.select(binding); } }}
      onArchive={(binding, value) => void run(async () => { await client.archive({ ...binding, archived: value }); if (detailController.state().binding?.taskId === binding.taskId) await detailController.refresh(); }, true)}
      onCancel={binding => void run(() => window.wivyn.execution.tasks.cancel(binding), true)}
      onCloseAttention={closeAttention}
      onRetry={binding => void run(() => reviewRetry(binding))}
      onResult={(resultId, binding) => void run(() => { onNavigate?.(); return resultLookup.load({ resultId, ...binding }); })} />
    {resultState.status === 'loading' && <p role="status">Loading selected result…</p>}
    {resultState.status === 'unavailable' && <p role="alert">Committed result unavailable. Refresh authoritative Engine state.</p>}
    {result && <TaskResultView reading={reportMemory.reading} referenceError={referenceError} result={result} busy={locked} onReference={value => { onNavigate?.(); const outcome = onReference?.(value) ?? refuseResult('unavailable'); if (outcome.status === 'refused') setReferenceError(outcome.message); }} onAction={onAction} />}
  </>;
}

export function TaskWorkspace(props: Parameters<typeof TaskWorkspaceView>[0]) {
  return <TaskWorkspaceView key={props.conversationId} {...props} />;
}
