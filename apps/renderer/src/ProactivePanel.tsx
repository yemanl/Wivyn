import { Button } from './components/ui/button';
import { BackButton, PageHeader, PageTab, PageTabs } from './components/feature-page';
import { RunNowRecovery } from './features/routines/RunNowRecovery';
import { runNowRecoverySession } from './features/routines/run-now-recovery';
import type { RunReceiptState } from './features/routines/run-receipt';
import { createRunReceipt, createRunReceiptSession } from './features/routines/run-receipt';
import { RunReceipt } from './features/routines/RunReceipt';
import { createExpiredReview } from './features/routines/expired-review';
import { createRepairSession, createRoutineRepair } from './features/routines/repair-controller';
import { RevisionRecovery } from './features/routines/RevisionRecovery';
import { RoutineCapabilities } from './features/routines/RoutineCapabilities';
import { occurrenceBinding, revealRoutineControl } from './features/routines/occurrence-navigation';
import { createProactiveReportMemory, restoreInboxReport } from './features/tasks/report-memory';
import type { ProactiveReportMemory } from './features/tasks/report-memory';
import { refuseResult } from './features/tasks/result-staging';
import type { StageResult } from './features/tasks/result-staging';
import { captureActionSource } from './features/actions/action-source';
import type { ActionSource } from './features/actions/action-source';
import type { ActionTarget } from './features/actions/destination-controller';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { InboxItem, Occurrence, Routine, RoutineProposalView, ResidentSettings, DesktopPlatform, TaskBinding, ProactiveClient } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
import { createRoutinePages, initialRoutinePage } from './features/routines/page-controller';
import { RoutineCenter } from './features/routines/RoutineCenter';
import { RoutineEditor } from './features/routines/RoutineEditor';
import { Inbox, ResidentControls } from './features/inbox/Inbox';
import { createInboxPages, initialInboxPage } from './features/inbox/page-controller';
import { createInboxSelection } from './features/inbox/result-selection';
import { matchesResultTarget } from './features/tasks/result-lookup';
import type { ResultLookupState } from './features/tasks/result-lookup';
import { TaskWorkspace } from './TaskWorkspace';

const runReceiptWrites = new WeakSet<() => Promise<void>>();
// Custody settlement defers retiring the in-flight owner until its post-success refresh.
const settledRefreshes = new WeakMap<() => Promise<void>, () => void>();
// True while a run() invocation still owns the operation and can refresh afterwards.
const runningOperations = new WeakSet<() => Promise<void>>();
const runReceipts = new Map<string, ReturnType<typeof createRunReceiptSession>>();
const taskTargets = new Map<string, TaskBinding>();
const routineWrites = new Set<() => Promise<void>>();
const proposalWrites = new Set<() => Promise<void>>();
const pendingWrites = new Map<string, () => Promise<void>>();
const repairSessions = new Map<string, ReturnType<typeof createRepairSession>>();
export function ProactivePanel({ conversationId, reportMemory: suppliedReportMemory, referenceDestination, onBack, onReference, onAction, onLocked, connected, onTaskTarget, client = window.wivyn.proactive, readPlatform = window.wivyn.desktopStatus }: {
  conversationId: string; reportMemory?: ProactiveReportMemory; referenceDestination?: string; connected: boolean; onBack(): void; onReference: StageResult; onAction(target: ActionTarget, source?: ActionSource): void; onLocked(value: boolean): void; onTaskTarget?(target: TaskBinding): void; client?: ProactiveClient; readPlatform?: () => Promise<DesktopPlatform>;
}) {
  useSyncExternalStore(runNowRecoverySession.subscribe, runNowRecoverySession.version, runNowRecoverySession.version);
  const [receipt] = useState(() => {
    const session = runReceipts.get(conversationId) ?? createRunReceiptSession();
    runReceipts.set(conversationId, session); return createRunReceipt(client, session, { navigation: () => navigationGeneration.current, settled: operation => {
      if (pendingWrites.get(conversationId) !== operation) return;
      const finish = () => {
        // Recheck ownership: a newer operation for this conversation must survive.
        if (pendingWrites.get(conversationId) !== operation) return;
        pending.current = null; pendingWrites.delete(conversationId); routineWrites.delete(operation);
        repairSessions.get(conversationId)?.release(operation);
      };
      // Only defer while that very run() is still executing and will refresh; a
      // settlement arriving after an unknown reply has already finished must retire
      // immediately, otherwise the stale pending operation would block later work.
      if (runningOperations.has(operation)) { settledRefreshes.set(operation, finish); return; }
      finish();
      if (alive.current) onLocked(!!repairSession.execution());
    } });
  });
  const receiptState = useSyncExternalStore(receipt.subscribe, receipt.state, receipt.state);
  useLayoutEffect(() => { receipt.connection(connected); }, [receipt, connected]);
  useLayoutEffect(() => () => { receiptFocus.current?.source.dispose(); receiptFocus.current = null; receipt.dispose(); }, [receipt]);
  const [reportMemory] = useState(() => suppliedReportMemory ?? createProactiveReportMemory());
  const [taskTarget, setTaskTarget] = useState<TaskBinding | undefined>(taskTargets.get(conversationId));
  const [taskNavigation, updateTaskNavigation] = useState(reportMemory.taskNavigation);
  function setTaskNavigation(value: number) { reportMemory.taskNavigation = value; updateTaskNavigation(value); }
  const [tab, updateTab] = useState(reportMemory.tab);
  function setTab(value: ProactiveReportMemory['tab']) {
    routineRunSource.current?.dispose(); routineRunSource.current = null;
    pendingRunFocus.current?.source.dispose(); pendingRunFocus.current?.guard?.dispose(); pendingRunFocus.current = null;
    setRoutineRun(null);
    reportMemory.tab = value; updateTab(value);
  }
  const [routineRun, setRoutineRun] = useState<{ binding: TaskBinding; occurrence: Occurrence; title: string } | null>(null);
  const routineRunSource = useRef<ActionSource | null>(null);
  const pendingRunFocus = useRef<{ kind: 'destination' | 'return'; source: ActionSource; guard?: ActionSource } | null>(null);
  const runReturn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const pending = pendingRunFocus.current;
    if (!pending) return;
    pendingRunFocus.current = null;
    if (pending.kind === 'destination') {
      if (pending.source.finish() && alive.current && connection.current && routineRun && tab === 'tasks') {
        runReturn.current?.focus({ preventScroll: true });
        revealRoutineControl(panel.current, runReturn.current);
      }
    } else {
      if (pending.guard?.finish() && alive.current && pending.source.restore(() => panel.current?.querySelector<HTMLElement>('[aria-label="Routines"] button:not(:disabled):not([aria-disabled="true"]), [data-routine-tab]:not(:disabled)') ?? null)) {
        revealRoutineControl(panel.current, document.activeElement instanceof HTMLElement ? document.activeElement : null);
      }
      pending.source.dispose();
    }
  }, [routineRun, tab]);
  const receiptFocus = useRef<{ source: ActionSource; before: RunReceiptState['receipt']; navigation: number } | null>(null);
  useLayoutEffect(() => {
    const focus = receiptFocus.current;
    if (!focus || busy) return;
    receiptFocus.current = null;
    if (focus.source.finish() && alive.current && connection.current && focus.navigation === navigationGeneration.current) {
      const target = receiptState.receipt !== focus.before ? panel.current?.querySelector<HTMLElement>('[data-receipt-refresh]:not(:disabled)')
        : panel.current?.querySelector<HTMLElement>('[data-original-operation]:not(:disabled)');
      if (target) { target.focus({ preventScroll: true }); revealRoutineControl(panel.current, target); }
      else if (focus.source.restore(() => panel.current?.querySelector<HTMLElement>('[data-routine-tab]') ?? null)) revealRoutineControl(panel.current, document.activeElement as HTMLElement);
    }
  });
  function requestRunNow(routine: Routine) {
    if (!alive.current || !connection.current || busy || mutating.current || repairSession.execution()) return;
    receiptFocus.current?.source.dispose();
    receiptFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null), before: receipt.state().receipt, navigation: navigationGeneration.current };
    const operation = receipt.operation(routine); runReceiptWrites.add(operation);
    void run(operation, true, true);
  }
  function openReceipt() {
    const state = receipt.state(); const binding = receipt.binding();
    if (!binding || !state.receipt || !state.confirmed || busy || mutating.current) return;
    const source = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null, () => panel.current?.querySelector<HTMLElement>('[data-receipt-open]') ?? null);
    retireSavedNavigation(); setTab('tasks');
    routineRunSource.current = source; pendingRunFocus.current = { kind: 'destination', source };
    setRoutineRun({ binding, occurrence: { ...state.confirmed }, title: state.receipt.title });
    taskTargets.set(conversationId, binding); setTaskTarget(binding);
    setTaskNavigation(navigationGeneration.current); onTaskTarget?.(binding);
  }
  function openRoutineRun(routine: Routine, occurrence: Occurrence) {
    if (!alive.current || !connection.current || busy || mutating.current) return;
    const binding = occurrenceBinding(routines.items, occurrences, routine, occurrence);
    if (!binding) { setError('Saved run task unavailable. Refresh authoritative Engine state.'); return; }
    const source = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null, () =>
      panel.current?.querySelector<HTMLElement>(`[data-occurrence-open="${occurrence.occurrenceId}"]`) ?? null);
    retireSavedNavigation();
    setTab('tasks');
    routineRunSource.current = source;
    pendingRunFocus.current = { kind: 'destination', source };
    setRoutineRun({ binding, occurrence: { ...occurrence }, title: routine.title });
    taskTargets.set(conversationId, binding); setTaskTarget(binding);
    setTaskNavigation(navigationGeneration.current); onTaskTarget?.(binding);
  }
  function returnToRoutineRuns() {
    const source = routineRunSource.current;
    const guard = captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    retireSavedNavigation();
    setTab('routines');
    if (source) pendingRunFocus.current = { kind: 'return', source, guard };
    else guard.dispose();
  }
  const [routineView, setRoutineView] = useState(initialRoutinePage);
  const [routinePages] = useState(() => createRoutinePages(client, setRoutineView));
  const routines = routineView.page ?? { items: [], next: null };
  const { occurrences, occurrenceNext } = routineView;
  const [proposals, setProposals] = useState<RoutineProposalView[]>([]);
  const [proposalNext, setProposalNext] = useState<string | null>(null);
  const [inboxView, setInboxView] = useState(initialInboxPage);
  const [inboxPages] = useState(() => createInboxPages(input => client.inboxFiltered(input), setInboxView));
  const [selected, updateSelected] = useState<InboxItem | null>(reportMemory.selected);
  function setSelected(value: InboxItem | null) { reportMemory.selected = value; updateSelected(value); }
  const [referenceError, setReferenceError] = useState('');
  const [resultState, updateResultState] = useState<ResultLookupState>(() => restoreInboxReport(reportMemory));
  function setResultState(value: ResultLookupState) { reportMemory.lookup = value; if (value.status !== 'ready') reportMemory.reading.current = null; updateResultState(value); }
  useEffect(() => { setReferenceError(''); }, [resultState.result?.resultId]);
  const [inboxSelection] = useState(() => createInboxSelection(client, setSelected, setResultState, resultState));
  const [settings, setSettings] = useState<ResidentSettings>({ enabled: false, notifications: false });
  const [platform, setPlatform] = useState<DesktopPlatform>({ resident: 'disabled', notification: 'disabled', navigation: null });
  const [repairSession] = useState(() => {
    const session = repairSessions.get(conversationId) ?? createRepairSession();
    repairSessions.set(conversationId, session); return session;
  });
  const repairFocus = useRef<{ source: ActionSource; proposalId?: string; editorIdentity?: string | undefined } | null>(null);
  const proposalGeneration = useRef(0);
  const [repair] = useState(() => createRoutineRepair(client, repairSession, value => {
    if (alive.current && connection.current) { proposalGeneration.current++; setProposals([value]); if (repairFocus.current) repairFocus.current.proposalId = value.proposal.proposalId; }
  }, { blocked: () => pendingWrites.has(conversationId) }));
  const [expiredReview] = useState(() => createExpiredReview(client, repair, repairSession));
  const expiredState = useSyncExternalStore(expiredReview.subscribe, expiredReview.state, expiredReview.state);
  const repairState = useSyncExternalStore(repair.subscribe, repair.state, repair.state);
  const editor = repairState.draft;
  const previousRepairOperation = useRef(repairSession.operation());
  useEffect(() => {
    const previous = previousRepairOperation.current;
    previousRepairOperation.current = repairSession.operation();
    if (previous && !repairSession.operation() && !pendingWrites.has(conversationId)) {
      setError(value => value.startsWith('A previous reply is unknown.') || value.startsWith('Reply unknown.') ? '' : value);
    }
  }, [repairState, repairSession, conversationId]);
  useLayoutEffect(() => {
    const pending = repairFocus.current;
    if (!pending || busy) return;
    repairFocus.current = null;
    if (!pending.source.finish() || !alive.current || !connection.current) return;
    if (pending.editorIdentity && editor?.identity !== pending.editorIdentity) return;
    const target = pending.editorIdentity && editor?.identity === pending.editorIdentity ? panel.current?.querySelector<HTMLElement>('[aria-label="Modify routine"] textarea:not(:disabled)') : pending.proposalId ? panel.current?.querySelector<HTMLElement>(`[data-proposal-confirm="${pending.proposalId}"]:not(:disabled)`) : !editor ? (panel.current?.querySelector<HTMLElement>('[aria-label="Routines"] button:not(:disabled):not([aria-disabled="true"])') ?? panel.current?.querySelector<HTMLElement>('[data-routine-tab]:not(:disabled)')) : null;
    if (target) { target.focus({ preventScroll: true }); revealRoutineControl(panel.current, target); } else if (pending.source.restore(() => panel.current?.querySelector<HTMLElement>('[aria-label="Tools for the modified plan"] button:not(:disabled)') ?? null)) {
      revealRoutineControl(panel.current, document.activeElement instanceof HTMLElement ? document.activeElement : null);
    }
  });
  function editRoutine(value: Routine | RoutineProposalView['proposal']) {
    if (!connection.current || busy || mutating.current) return;
    expiredReview.invalidate(); repair.invalidatePresentation();
    repairFocus.current?.source.dispose(); repairFocus.current = null; proposalGeneration.current++;
    repair.open(value); void repair.refresh();
  }
  function prepareExpired(value: RoutineProposalView) {
    if (!connection.current || busy || mutating.current || pending.current || repairSession.execution()) return;
    retireSavedNavigation(); proposalGeneration.current++;
    repairFocus.current?.source.dispose();
    const focus = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null), editorIdentity: undefined as string | undefined };
    repairFocus.current = focus;
    void run(async () => {
      if (await expiredReview.prepare(value)) {
        focus.editorIdentity = repairSession.draft()?.identity;
        await repair.refresh();
      }
    });
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(pendingWrites.has(conversationId) ? 'A previous reply is unknown. Retry the retained original operation or refresh authoritative state.' : '');
  const panel = useRef<HTMLElement>(null);
  const alive = useRef(true);
  const connection = useRef(connected); connection.current = connected;
  const pending = useRef<(() => Promise<void>) | null>(pendingWrites.get(conversationId) ?? null);
  pending.current = pendingWrites.get(conversationId) ?? null;
  const mutating = useRef(false);
  useEffect(() => { if (alive.current) onLocked(mutating.current || !!repairSession.execution()); }, [repairState, repairSession]);
  const lastNavigation = useRef<string | null>(reportMemory.lastNavigation);
  const navigationGeneration = useRef(reportMemory.taskNavigation);
  const receiptNavigation = useRef(navigationGeneration.current);
  useLayoutEffect(() => {
    if (receiptNavigation.current === navigationGeneration.current) return;
    receiptNavigation.current = navigationGeneration.current;
    receipt.invalidate();
    receiptFocus.current?.source.dispose(); receiptFocus.current = null;
  });
  const navigationPending = useRef<number | null>(null);
  const navigationSource = useRef<ActionSource | null>(null);
  const failedSource = useRef<{ version: number; source: ActionSource } | null>(null);
  useLayoutEffect(() => {
    const failed = failedSource.current;
    if (busy || !failed) return;
    failedSource.current = null;
    if (alive.current && connection.current && failed.version === navigationGeneration.current) failed.source.restoreFailure();
    failed.source.dispose();
  }, [busy, error]);
  async function loadProposals(cursor?: string, announceFailure = false) {
    const generation = ++proposalGeneration.current; const draft = repairSession.draft();
    const presentation = navigationGeneration.current;
    const current = () => alive.current && connection.current && generation === proposalGeneration.current
      && presentation === navigationGeneration.current && repairSession.draft() === draft;
    try {
      const page = await client.pendingProposals({ limit: 16, ...(cursor ? { cursor } : {}) });
      if (!current()) return;
      const values = await Promise.all(page.items.map(p => client.proposal({ proposalId: p.proposalId })));
      if (current()) { setProposals(values); setProposalNext(page.next); }
    } catch (error) {
      // The loader owns failure publication as well as success. Callers must not
      // announce a rejected read after its navigation, draft or request expires.
      if (!current()) return;
      if (announceFailure) setError('Could not refresh pending proposals. Refresh authoritative Engine state.');
      else throw error;
    }
  }
  function retireSavedNavigation() {
    expiredReview.invalidate(); repair.invalidatePresentation();
    repairFocus.current?.source.dispose(); repairFocus.current = null;
    navigationGeneration.current++;
    // Cancel a pending handoff without discarding an idle, confirmed Inbox result.
    if (navigationPending.current !== null) { navigationPending.current = null; inboxSelection.invalidate(); }
    navigationSource.current?.dispose(); navigationSource.current = null;
    failedSource.current?.source.dispose(); failedSource.current = null;
  }
  function openRecordedAction(target: ActionTarget) {
    retireSavedNavigation();
    onAction(target);
  }
  function captureInboxSource(itemId: string) {
    return captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null, () => {
      const detail = panel.current?.querySelector<HTMLElement>('[data-inbox-detail]');
      return (detail?.dataset.inboxDetail === itemId ? detail.querySelector<HTMLElement>('[data-inbox-open]') : null)
        ?? panel.current?.querySelector<HTMLElement>('[data-inbox-refresh]') ?? null;
    });
  }
  async function navigate(itemId: string, source?: ActionSource) {
    expiredReview.invalidate(); repair.invalidatePresentation(); proposalGeneration.current++;
    repairFocus.current?.source.dispose(); repairFocus.current = null;
    const version = ++navigationGeneration.current;
    navigationPending.current = version;
    navigationSource.current?.dispose(); navigationSource.current = source ?? null;
    let restoringFocus = false;
    try {
      const item = await inboxSelection.select(itemId);
      if (!item || !alive.current || !connection.current || version !== navigationGeneration.current) return;
      switch (item.target.kind) {
        case 'routine_proposal': {
          const value = await client.proposal({ proposalId: item.target.proposalId });
          if (value.proposal.proposalId !== item.target.proposalId || value.proposal.conversationId !== item.conversationId || item.routineId !== null && value.proposal.routineId !== item.routineId) throw new Error('unavailable');
          if (alive.current && connection.current && version === navigationGeneration.current) { setProposals([value]); setTab('routines'); } break;
        }
        case 'routine': {
          if (alive.current) { setTab('routines'); await routinePages.navigate(item.target.routineId, item.conversationId); } break;
        }
        case 'action_approval': if (alive.current && connection.current && version === navigationGeneration.current) onAction({ conversationId: item.conversationId, proposalId: item.target.proposalId }, source); break;
        case 'attention': if (alive.current) { const binding = { conversationId: item.conversationId, taskId: item.target.taskId }; taskTargets.set(conversationId, binding); setTaskTarget(binding); setTaskNavigation(version); onTaskTarget?.(binding); setTab('tasks'); } break;
        case 'result': {
          const value = await client.result({ resultId: item.target.resultId });
          if (!alive.current || !connection.current || version !== navigationGeneration.current) return;
          if (!item.taskId || !matchesResultTarget(value, { resultId: item.target.resultId, conversationId: item.conversationId, taskId: item.taskId })) throw new Error('unavailable');
          const binding = { conversationId: value.conversationId, taskId: value.taskId };
          taskTargets.set(conversationId, binding); setTaskTarget(binding); setTaskNavigation(version); onTaskTarget?.(binding); setTab('tasks'); break;
        }
      }
    } catch (error) {
      if (alive.current && connection.current && version === navigationGeneration.current) {
        setError('Could not open saved destination. Refresh authoritative Engine state.');
        restoringFocus = !!source;
        if (source) failedSource.current = { version, source };
      }
      throw error;
    } finally {
      if (navigationPending.current === version) navigationPending.current = null;
      if (navigationSource.current === source) navigationSource.current = null;
      if (!restoringFocus) source?.dispose();
    }
  }
  async function run(operation: () => Promise<void>, write = false, routineWrite = false) {
    if (mutating.current) return;
    const presentationVersion = navigationGeneration.current;
    const currentPresentation = () => alive.current && connection.current && presentationVersion === navigationGeneration.current;
    const retained = pendingWrites.get(conversationId);
    if (write && retained && retained !== operation) { setError('Resolve the retained original operation before starting another change.'); return; }
    // This window session survives remount. A retry waits for the previous attempt
    // to settle; a view-local busy flag cannot serialize separate mounted instances.
    const execution = write ? repairSession.beginExecution(operation) : null;
    if (write && !execution) return;
    const ownsExecution = () => !write || repairSession.execution() === execution;
    mutating.current = true;
    setBusy(true); setError(''); onLocked(true);
    if (routineWrite) routineWrites.add(operation);
    if (write && routineWrites.has(operation)) routinePages.invalidateReads();
    if (write) { pending.current = operation; pendingWrites.set(conversationId, operation); }
    runningOperations.add(operation);
    try {
      await operation();
      if (!ownsExecution()) return;
      if (write && pendingWrites.get(conversationId) === operation) {
        pending.current = null; pendingWrites.delete(conversationId);
        if (routineWrites.delete(operation) && currentPresentation()) {
          if (!alive.current || !connection.current) settledRefreshes.get(operation)?.();
          await routinePages.refresh();
          if (!proposalWrites.has(operation) && ownsExecution() && currentPresentation()) { try { await loadProposals(); } catch { if (currentPresentation() && ownsExecution()) setError('Could not refresh pending proposals. Refresh authoritative Engine state.'); } }
        }
        const settle = settledRefreshes.get(operation); if (settle) { settledRefreshes.delete(operation); settle(); }
      }
    }
    catch (error) {
      if (!ownsExecution() || write && pendingWrites.get(conversationId) !== operation) return;
      const failure = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
      const runReceiptWrite = write && runReceiptWrites.has(operation);
      if (runReceiptWrite && error instanceof Error && error.message === 'run_now_not_attempted') { pending.current = null; pendingWrites.delete(conversationId); routineWrites.delete(operation); }
      if (write && !runReceiptWrite && failure.success && !['runtime_unavailable', 'corrupt_store'].includes(failure.data)) { pending.current = null; pendingWrites.delete(conversationId); routineWrites.delete(operation); proposalWrites.delete(operation); }
      // Settlement above belongs to the original operation even after navigation.
      // Its error copy belongs only to the presentation that started it.
      if (currentPresentation()) setError(runReceiptWrite && error instanceof Error && error.message === 'run_now_not_attempted' ? 'Request was not sent or saved: retained request capacity or size bound was reached. The unsaved request will not survive quit.' : runReceiptWrite && error instanceof Error && ['run_now_conflict', 'run_now_unavailable', 'run_now_uncertain'].includes(error.message) ? 'Run now acceptance or local request cleanup is unresolved. Inspect retained Run now requests before another action; do not resend.' : write && pendingWrites.get(conversationId) === operation ? 'Reply unknown. Reconcile or retry the original operation; its identity is retained in this window.' : `Could not complete the operation${failure.success ? ` (${failure.data})` : ''}. Refresh authoritative Engine state.`);
      // A routine write invalidates its page before awaiting. An unknown/failed reply
      // must restore a current read-only page; retained mutation custody still blocks
      // dependent writes. A read failure here never replaces the operation alert.
      if (write && routineWrites.delete(operation) && currentPresentation()) {
        try { await routinePages.refresh(); if (!proposalWrites.has(operation) && ownsExecution() && currentPresentation()) await loadProposals(); } catch { /* keep the original failure */ }
      }
    }
    finally {
      runningOperations.delete(operation);
      // A settlement arriving while this run is still executing stays deferred to the
      // normal success refresh, or to the initial settlement path when unmounted.
      const deferred = settledRefreshes.get(operation);
      if (deferred && !alive.current) { settledRefreshes.delete(operation); deferred(); }
      const owned = ownsExecution();
      if (owned && write) {
        if (pendingWrites.get(conversationId) !== operation) { repairSession.release(operation); proposalWrites.delete(operation); }
        repairSession.finishExecution(execution!);
      }
      mutating.current = false;
      if (alive.current) { setBusy(false); if (owned) onLocked(!!repairSession.execution()); }
    }
  }
  useLayoutEffect(() => {
    if (connected && repair.state().draft) void repair.refresh();
    return () => { repairFocus.current?.source.dispose(); repairFocus.current = null; proposalGeneration.current++; expiredReview.dispose(); repair.dispose(); };
  }, [repair]);
  useLayoutEffect(() => { repair.connection(connected); expiredReview.connection(connected); if (!connected) { proposalGeneration.current++; repairFocus.current?.source.dispose(); repairFocus.current = null; } }, [repair, connected]);
  useEffect(() => {
    alive.current = true;
    inboxPages.activate();
    routinePages.activate(); routinePages.connection(connected);
    if (connected) void routinePages.refresh();
    if (connected) void inboxPages.refresh();
    void run(async () => { await loadProposals(); if (alive.current) setSettings(await client.resident()); });
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await readPlatform();
        if (!stopped) {
          setPlatform(value);
          if (value.navigation && value.navigation !== lastNavigation.current) { lastNavigation.current = value.navigation; reportMemory.lastNavigation = value.navigation; await navigate(value.navigation); }
        }
      } catch { /* Explicit refresh still reports transport failures. */ }
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => { stopped = true; alive.current = false; navigationGeneration.current++; navigationPending.current = null; navigationSource.current?.dispose(); failedSource.current?.source.dispose(); routineRunSource.current?.dispose(); pendingRunFocus.current?.source.dispose(); pendingRunFocus.current?.guard?.dispose(); inboxPages.dispose(); routinePages.dispose(); inboxSelection.dispose(); clearTimeout(timer); onLocked(false); };
  }, [conversationId]);
  useEffect(() => { if (!connected) { navigationGeneration.current++; navigationPending.current = null; navigationSource.current?.dispose(); failedSource.current?.source.dispose(); inboxPages.invalidateReads(); inboxSelection.suspend(); } routinePages.connection(connected); }, [connected, inboxPages, routinePages]);
  const revealedRoutinePage = useRef<typeof routineView.page>(null);
  useEffect(() => {
    if (routineView.targetId && tab === 'routines' && revealedRoutinePage.current !== routineView.page) {
      revealedRoutinePage.current = routineView.page;
      panel.current?.querySelector(`[data-routine-id="${routineView.targetId}"] h3`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [routineView.targetId, routineView.page, tab]);
  return <section ref={panel} className="capability-manager work-surface feature-page mx-auto flex w-full max-w-[880px] flex-col gap-4 px-8 pb-16" aria-label="Routines and inbox">
    <PageHeader className="pb-1" title="Routines & inbox" back={<BackButton autoFocus disabled={busy} onClick={onBack}>Back to conversation</BackButton>}
      description={<p>Result follow-ups use selected ordinary chat: {referenceDestination ?? conversationId}. Staging keeps its draft; only Send submits.</p>} />
    <PageTabs aria-label="Proactive views" className="mb-6">{(['inbox', 'routines', 'tasks', 'settings'] as const).map(value => <PageTab key={value} active={value === tab} disabled={busy} data-routine-tab={value === 'routines' ? '' : undefined} onClick={() => { retireSavedNavigation(); setTab(value); }}>{value[0]!.toUpperCase() + value.slice(1)}</PageTab>)}</PageTabs>
    {!connected && <p role="status">Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.</p>}
    {/* The Routines region renders this error itself, so the panel does not duplicate it. */}
    {error && tab !== 'routines' && <p role="alert">{error}</p>}
    {pending.current && <Button variant="outline" size="sm" data-original-operation="" onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} disabled={busy || !connected || !!repairSession.execution()} type="button" onClick={() => { if (connected && !busy && !repairSession.execution()) { if (runReceiptWrites.has(pending.current!)) { receiptFocus.current?.source.dispose(); receiptFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null), before: receipt.state().receipt, navigation: navigationGeneration.current }; } if (proposalWrites.has(pending.current!)) { repairFocus.current?.source.dispose(); repairFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null) }; } void run(pending.current!, true); } }}>Retry original operation</Button>}
    {client.runNowRequests && !routineRun && <RunNowRecovery client={client.runNowRequests} connected={connected} busy={busy} activeReceipt={receiptState.receipt?.requestId ?? null} navigation={() => navigationGeneration.current} onAccepted={proof => { if (receipt.recover(proof)) receipt.connection(connected); }} onReceipt={proof => {
      // Explicit owner choice establishes this exact receipt, replacing an older one.
      if (!receipt.recover(proof, { replace: true })) return;
      receipt.connection(connected);
      retireSavedNavigation(); setTab('routines');
      receiptFocus.current?.source.dispose(); receiptFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null), before: null, navigation: navigationGeneration.current };
    }} />}
    {(tab === 'routines' || routineRun) && <div hidden={tab !== 'routines'} inert={tab !== 'routines'} data-routine-source>
      {expiredState.message && <p role={expiredState.status === 'unavailable' ? 'alert' : 'status'}>{expiredState.message}</p>}
      <RunReceipt state={receiptState} connected={connected} busy={busy} onRefresh={() => void receipt.refresh()} onOpen={openReceipt} />
      <RoutineCenter error={error} onPrepareExpired={prepareExpired} onOpenOccurrence={openRoutineRun} activeOnly={routineView.activeOnly} pageStatus={routineView.status} hasPage={routineView.page !== null} connected={connected}
        occurrencesUnavailable={routineView.occurrencesUnavailable} onActiveOnly={value => { if (connected && !busy) void routinePages.filter(value); }}
        routines={routines.items} proposals={proposals} occurrences={occurrences} busy={busy} now={new Date().toISOString()}
        onConfirm={input => void run(async () => { await client.confirm(input); }, true, true)}
        onControl={(operation, routine) => { if (operation === 'runNow') { requestRunNow(routine); return; } const input = { routineId: routine.routineId, expectedRevision: routine.revision, requestId: crypto.randomUUID() }; void run(async () => { await client[operation](input); }, true, true); }}
        onEdit={editRoutine}
        onReload={() => { if (connected && !busy) { void routinePages.refresh(); void loadProposals(undefined, true); } }}
        {...(routines.next ? { onMore: () => { if (connected && !busy) void routinePages.next(); } } : {})} />
      {proposals.filter(p => p.state === 'pending').map(({ proposal }) => <Button variant="outline" size="sm" key={proposal.proposalId} type="button" disabled={busy || !connected} onClick={() => editRoutine(proposal)}>Revise proposed plan: {proposal.title}</Button>)}
      {routines.items.filter(r => occurrenceNext[r.routineId]).map(r => <Button variant="outline" size="sm" key={r.routineId} type="button" disabled={busy || !connected || routineView.status !== 'ready'} onClick={() => { if (connected && !busy) void routinePages.moreOccurrences(r.routineId); }}>More occurrences: {r.title}</Button>)}
      {proposalNext && <Button variant="outline" size="sm" type="button" disabled={busy || !connected} onClick={() => void run(() => loadProposals(proposalNext))}>Next proposal page</Button>}
      {editor && <>
        <RevisionRecovery key={editor.identity} controller={repair} state={repairState} disabled={busy || !!pending.current || !!repairSession.execution()} connected={connected} />
        <h3>Retained edited definition — expected revision {editor.expectedRevision}</h3>
        <RoutineCapabilities controller={repair} state={repairState} disabled={busy || !connected} />
        <RoutineEditor fields={editor.fields} onField={(key, text) => repair.field(key, text)} value={editor.value} busy={busy || !connected} canReview={repair.canReview() && !pending.current} onChange={value => repair.change(value)} onPropose={() => {
          if (!connected || busy || mutating.current || pending.current) return;
          const review = repair.review(); if (!review) return;
          repairFocus.current?.source.dispose(); repairFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null) };
          proposalGeneration.current++;
          if (!repairSession.retain(review.execute)) return;
          proposalWrites.add(review.execute);
          void run(review.execute, true, true);
        }} />
        <Button variant="outline" size="sm" type="button" disabled={busy || !connected} onClick={() => { repairFocus.current?.source.dispose(); repairFocus.current = { source: captureActionSource(document.activeElement instanceof HTMLElement ? document.activeElement : null) }; expiredReview.invalidate(); repair.cancel(); }}>Cancel modifications</Button>
      </>}
    </div>}
    {tab === 'inbox' && <Inbox reading={reportMemory.reading} referenceError={referenceError} items={inboxView.page?.items ?? []} selected={selected} result={resultState.result} resultStatus={resultState.status}
      hidden={inboxView.hidden} unreadOnly={inboxView.unreadOnly} next={inboxView.page?.next ?? null} pageStatus={inboxView.status} hasPage={inboxView.page !== null}
      connected={connected} busy={busy} error={error}
      onSelect={id => { if (connected) void run(async () => { retireSavedNavigation(); await inboxSelection.select(id); }); }}
      onReload={() => { if (connected) void inboxPages.refresh(); }} onNext={() => { if (connected) void inboxPages.next(); }}
      onHidden={value => { if (connected) void inboxPages.filter(value, inboxView.unreadOnly); }}
      onUnreadOnly={value => { if (connected) void inboxPages.filter(inboxView.hidden, value); }}
      onDecide={input => { if (connected) void run(async () => {
        inboxPages.invalidateReads();
        const item = await client.decideInbox(input);
        if (alive.current) { if (reportMemory.selected?.itemId === item.itemId) setSelected(item); await inboxPages.refresh(); }
      }, true); }}
      onNavigate={item => { if (connected && !mutating.current) { const source = captureInboxSource(item.itemId); void run(() => navigate(item.itemId, source)); } }}
      onReference={id => {
        // Use the exact already loaded/validated report. No asynchronous reread can
        // substitute another report, destination or mounted lifetime after activation.
        retireSavedNavigation();
        const value = resultState.result;
        const valid = alive.current && connection.current && resultState.status === 'ready' && selected?.target.kind === 'result' && value && selected.taskId && matchesResultTarget(value, { resultId: id, taskId: selected.taskId, conversationId: selected.conversationId }) && id === selected.target.resultId;
        const outcome = valid ? onReference(value) : refuseResult(connection.current ? 'result' : 'unavailable');
        if (outcome.status === 'refused') setReferenceError(outcome.message);
      }} />}
    {tab === 'tasks' && routineRun && <section aria-label="Routine run destination" style={{ overflowWrap: 'anywhere' }}>
      <Button variant="outline" size="sm" ref={runReturn} type="button" onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={returnToRoutineRuns}>Back to routine runs</Button>
      <p>{routineRun.title}: {routineRun.occurrence.scheduledAt}. {routineRun.occurrence.kind === 'scheduled' ? 'Scheduled' : 'Run now'}; saved revision {routineRun.occurrence.revision}.</p>
      <p>Saved task: {routineRun.binding.taskId}. Source conversation: {routineRun.binding.conversationId}. The task detail below determines the outcome.</p>
    </section>}
    {tab === 'tasks' && <TaskWorkspace reportMemory={reportMemory.tasks} targetNavigation={taskNavigation} onNavigate={retireSavedNavigation} client={client} connected={connected} key={taskTarget?.conversationId ?? conversationId} conversationId={taskTarget?.conversationId ?? conversationId} {...(taskTarget ? { target: taskTarget } : {})} onReference={onReference} onAction={openRecordedAction} />}
    {tab === 'settings' && <ResidentControls settings={settings} busy={busy} residentStatus={`Tray: ${platform.resident}`} notificationStatus={`Notifications: ${platform.notification}. OS delivery and permission are not guaranteed.`} error={error}
      onChange={value => void run(async () => { await client.setResident(value); if (alive.current) { setSettings(await client.resident()); setPlatform(await window.wivyn.desktopStatus()); } }, true)} />}
  </section>;
}
