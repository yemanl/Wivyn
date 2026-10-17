import { useEffect, useRef, useState } from 'react';
import type { InboxItem, PublicPage, Routine, RoutineProposalView, Occurrence, TaskResult, ResidentSettings, DesktopPlatform, TaskBinding } from '@wivyn/contracts';
import { ProactiveErrorSchema } from '@wivyn/contracts';
import { RoutineCenter } from './features/routines/RoutineCenter';
import { RoutineEditor } from './features/routines/RoutineEditor';
import { Inbox, ResidentControls } from './features/inbox/Inbox';
import { createInboxPages, initialInboxPage } from './features/inbox/page-controller';
import { createInboxSelection } from './features/inbox/result-selection';
import type { ResultLookupState } from './features/tasks/result-lookup';
import { TaskWorkspace } from './TaskWorkspace';

function definition(value: Routine | RoutineProposalView['proposal']): Definition {
  const { conversationId, title, content, schedule, capabilities, budget } = value; return { conversationId, title, content, schedule, capabilities, budget };
}
const pendingWrites = new Map<string, () => Promise<void>>();
type Editor = { value: Definition; routineId: string; expectedRevision: number; proposalId: string };
const editors = new Map<string, Editor>();
type Definition = Pick<Routine, 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>;
export function ProactivePanel({ conversationId, onBack, onReference, onAction, onLocked, connected }: {
  conversationId: string; connected: boolean; onBack(): void; onReference(result: TaskResult): void; onAction(conversationId: string): void; onLocked(value: boolean): void;
}) {
  const client = window.wivyn.proactive;
  const [taskTarget, setTaskTarget] = useState<TaskBinding>();
  const [tab, setTab] = useState<'routines' | 'inbox' | 'tasks' | 'settings'>('inbox');
  const [routines, setRoutines] = useState<PublicPage<Routine>>({ items: [], next: null });
  const [proposals, setProposals] = useState<RoutineProposalView[]>([]);
  const [proposalNext, setProposalNext] = useState<string | null>(null);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [occurrenceNext, setOccurrenceNext] = useState<Record<string, string | null>>({});
  const [inboxView, setInboxView] = useState(initialInboxPage);
  const [inboxPages] = useState(() => createInboxPages(input => client.inboxFiltered(input), setInboxView));
  const [selected, setSelected] = useState<InboxItem | null>(null);
  const [resultState, setResultState] = useState<ResultLookupState>({ status: 'idle', result: null });
  const [inboxSelection] = useState(() => createInboxSelection(client, setSelected, setResultState));
  const [settings, setSettings] = useState<ResidentSettings>({ enabled: false, notifications: false });
  const [platform, setPlatform] = useState<DesktopPlatform>({ resident: 'disabled', notification: 'disabled', navigation: null });
  const [editor, updateEditor] = useState<Editor | null>(editors.get(conversationId) ?? null);
  function setEditor(value: Editor | null) { if (value) editors.set(conversationId, value); else editors.delete(conversationId); updateEditor(value); }
  const [capabilities, setCapabilities] = useState<Awaited<ReturnType<typeof client.capabilities>>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(pendingWrites.has(conversationId) ? 'A previous reply is unknown. Retry the retained original operation or refresh authoritative state.' : '');
  const alive = useRef(true);
  const pending = useRef<(() => Promise<void>) | null>(pendingWrites.get(conversationId) ?? null);
  const mutating = useRef(false);
  const lastNavigation = useRef<string | null>(null);
  async function loadRoutines(cursor?: string) {
    const page = await client.routines({ limit: 16, ...(cursor ? { cursor } : {}) });
    const runs = await Promise.all(page.items.map(r => client.occurrences({ routineId: r.routineId, limit: 32 })));
    if (alive.current) { setRoutines(page); setOccurrences(runs.flatMap(p => p.items)); setOccurrenceNext(Object.fromEntries(page.items.map((r, index) => [r.routineId, runs[index]!.next]))); }
  }
  async function loadProposals(cursor?: string) {
    const page = await client.pendingProposals({ limit: 16, ...(cursor ? { cursor } : {}) });
    const values = await Promise.all(page.items.map(p => client.proposal({ proposalId: p.proposalId })));
    if (alive.current) { setProposals(values); setProposalNext(page.next); }
  }
  async function navigate(itemId: string) {
    const item = await inboxSelection.select(itemId);
    if (!item) return;
    switch (item.target.kind) {
      case 'routine_proposal': {
        const value = await client.proposal({ proposalId: item.target.proposalId });
        if (alive.current) { setProposals([value]); setTab('routines'); } break;
      }
      case 'routine': {
        const value = await client.routine({ routineId: item.target.routineId });
        const runs = await client.occurrences({ routineId: value.routineId, limit: 32 });
        if (alive.current) { setRoutines({ items: [value], next: null }); setOccurrences(runs.items); setOccurrenceNext({ [value.routineId]: runs.next }); setTab('routines'); } break;
      }
      case 'action_approval': onAction(item.conversationId); break;
      case 'attention': if (alive.current) { setTaskTarget({ conversationId: item.conversationId, taskId: item.target.taskId }); setTab('tasks'); } break;
      case 'result': if (alive.current) setTab('inbox'); break;
    }
  }
  async function run(operation: () => Promise<void>, write = false) {
    if (mutating.current) return;
    if (write && pending.current && pending.current !== operation) { setError('Resolve the retained original operation before starting another change.'); return; }
    mutating.current = true;
    setBusy(true); setError(''); onLocked(true);
    if (write) { pending.current = operation; pendingWrites.set(conversationId, operation); }
    try { await operation(); if (write) { pending.current = null; pendingWrites.delete(conversationId); } }
    catch (error) {
      const failure = ProactiveErrorSchema.safeParse(error instanceof Error ? error.message : '');
      if (write && failure.success && !['runtime_unavailable', 'corrupt_store'].includes(failure.data)) { pending.current = null; pendingWrites.delete(conversationId); }
      if (alive.current) setError(write && pending.current ? 'Reply unknown. Reconcile or retry the original operation; its identity is retained in this window.' : `Could not complete the operation${failure.success ? ` (${failure.data})` : ''}. Refresh authoritative Engine state.`);
    }
    finally { mutating.current = false; if (alive.current) setBusy(false); onLocked(false); }
  }
  useEffect(() => {
    alive.current = true;
    inboxPages.activate();
    if (connected) void inboxPages.refresh();
    void run(async () => { await Promise.all([loadRoutines(), loadProposals()]); setSettings(await client.resident()); setCapabilities(await client.capabilities()); });
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await window.wivyn.desktopStatus();
        if (!stopped) {
          setPlatform(value);
          if (value.navigation && value.navigation !== lastNavigation.current) { lastNavigation.current = value.navigation; await navigate(value.navigation); }
        }
      } catch { /* Explicit refresh still reports transport failures. */ }
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => { stopped = true; alive.current = false; inboxPages.dispose(); inboxSelection.invalidate(); clearTimeout(timer); onLocked(false); };
  }, [conversationId]);
  useEffect(() => { if (!connected) inboxPages.invalidateReads(); }, [connected, inboxPages]);
  return <section className="capability-manager" aria-label="Routines and inbox">
    <button type="button" autoFocus disabled={busy} onClick={onBack}>Back to conversation</button>
    <nav aria-label="Proactive views">{(['inbox', 'routines', 'tasks', 'settings'] as const).map(value => <button key={value} type="button" disabled={busy} aria-current={value === tab ? 'page' : undefined} onClick={() => setTab(value)}>{value[0]!.toUpperCase() + value.slice(1)}</button>)}</nav>
    {!connected && <p role="status">Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.</p>}
    {error && <p role="alert">{error}</p>}
    {pending.current && <button disabled={busy} type="button" onClick={() => void run(pending.current!, true)}>Retry original operation</button>}
    {tab === 'routines' && <>
      <RoutineCenter routines={routines.items} proposals={proposals} occurrences={occurrences} busy={busy} now={new Date().toISOString()} error={error}
        onConfirm={input => void run(async () => { await client.confirm(input); await Promise.all([loadRoutines(), loadProposals()]); }, true)}
        onControl={(operation, routine) => { const input = { routineId: routine.routineId, expectedRevision: routine.revision, requestId: crypto.randomUUID() }; void run(async () => { await client[operation](input); await loadRoutines(); }, true); }}
        onEdit={routine => setEditor({ value: definition(routine), routineId: routine.routineId, expectedRevision: routine.revision, proposalId: crypto.randomUUID() })}
        onReload={() => void run(async () => { await Promise.all([loadRoutines(), loadProposals()]); })}
        {...(routines.next ? { onMore: () => void run(() => loadRoutines(routines.next!)) } : {})} />
      {proposals.filter(p => p.state === 'pending').map(({ proposal }) => <button key={proposal.proposalId} type="button" disabled={busy} onClick={() => setEditor({ value: definition(proposal), routineId: proposal.routineId, expectedRevision: proposal.expectedRevision, proposalId: crypto.randomUUID() })}>Revise proposed plan: {proposal.title}</button>)}
      {routines.items.filter(r => occurrenceNext[r.routineId]).map(r => <button key={r.routineId} type="button" disabled={busy} onClick={() => void run(async () => { const page = await client.occurrences({ routineId: r.routineId, limit: 32, cursor: occurrenceNext[r.routineId]! }); if (alive.current) { setOccurrences(current => [...current, ...page.items]); setOccurrenceNext(current => ({ ...current, [r.routineId]: page.next })); } })}>More occurrences: {r.title}</button>)}
      {proposalNext && <button type="button" disabled={busy} onClick={() => void run(() => loadProposals(proposalNext))}>Next proposal page</button>}
      {editor && <>
        <fieldset disabled={busy}><legend>Tools for the modified plan</legend>{capabilities.map(c => <label key={c.id}><input type="checkbox" checked={editor.value.capabilities.some(v => v.id === c.id)} onChange={event => setEditor({ ...editor, value: { ...editor.value, capabilities: event.target.checked ? [...editor.value.capabilities, c] : editor.value.capabilities.filter(v => v.id !== c.id) } })} />{c.label}</label>)}</fieldset>
        <RoutineEditor value={editor.value} busy={busy} onChange={value => setEditor({ ...editor, value })} onPropose={() => {
          const { value, proposalId, routineId, expectedRevision } = editor;
          void run(async () => { const p = await client.propose({ ...value, proposalId, routineId, expectedRevision }); setProposals([await client.proposal({ proposalId: p.proposalId })]); setEditor(null); }, true);
        }} />
      </>}
    </>}
    {tab === 'inbox' && <Inbox items={inboxView.page?.items ?? []} selected={selected} result={resultState.result} resultStatus={resultState.status}
      hidden={inboxView.hidden} unreadOnly={inboxView.unreadOnly} next={inboxView.page?.next ?? null} pageStatus={inboxView.status} hasPage={inboxView.page !== null}
      connected={connected} busy={busy} error={error}
      onSelect={id => { if (connected) void run(async () => { await inboxSelection.select(id); }); }}
      onReload={() => { if (connected) void inboxPages.refresh(); }} onNext={() => { if (connected) void inboxPages.next(); }}
      onHidden={value => { if (connected) void inboxPages.filter(value, inboxView.unreadOnly); }}
      onUnreadOnly={value => { if (connected) void inboxPages.filter(inboxView.hidden, value); }}
      onDecide={input => { if (connected) void run(async () => {
        inboxPages.invalidateReads();
        const item = await client.decideInbox(input);
        if (alive.current) { setSelected(current => current?.itemId === item.itemId ? item : current); await inboxPages.refresh(); }
      }, true); }}
      onNavigate={item => { if (connected) void run(() => navigate(item.itemId)); }}
      onReference={id => { if (connected) void run(async () => { const value = await client.result({ resultId: id }); if (alive.current) onReference(value); }); }} />}
    {tab === 'tasks' && <TaskWorkspace key={taskTarget?.conversationId ?? conversationId} conversationId={taskTarget?.conversationId ?? conversationId} {...(taskTarget ? { target: taskTarget } : {})} onReference={onReference} onAction={() => onAction(taskTarget?.conversationId ?? conversationId)} />}
    {tab === 'settings' && <ResidentControls settings={settings} busy={busy} residentStatus={`Tray: ${platform.resident}`} notificationStatus={`Notifications: ${platform.notification}. OS delivery and permission are not guaranteed.`} error={error}
      onChange={value => void run(async () => { await client.setResident(value); if (alive.current) { setSettings(await client.resident()); setPlatform(await window.wivyn.desktopStatus()); } }, true)} />}
  </section>;
}
