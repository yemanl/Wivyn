import { SavedConversations } from './SavedConversations';
import { Presentation } from './Presentation';
import { DesktopShell } from './DesktopShell';
import { AppSidebar } from './shell/AppSidebar';
import { ConversationHeader } from './shell/ConversationHeader';
import { Composer } from './shell/Composer';
import { useShellStore } from './shell-store';
import { createTaskReportMemory, createProactiveReportMemory } from './features/tasks/report-memory';
import { ActionDestination } from './features/actions/ActionDestination';
import { useActionNavigation } from './features/actions/use-action-navigation';
import { ConversationPinControls } from './ConversationPinControls';
import { orderConversations } from './conversation-pin-order';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopBridge, TaskBinding, TaskResult } from '@wivyn/contracts';
import { useConversation } from './useConversation';
import { MemoryManager } from './memory/MemoryManager';
import { CapabilityManager } from './Capabilities';
import { ProactivePanel } from './ProactivePanel';
import { Transcript } from './Transcript';
import { filterConversations } from './conversation-filter';
import './theme.css';
import './components/presentation.css';
import './components/pin-sorting.css';
import './features.css';
declare global { interface Window { wivyn: DesktopBridge } }

// The macOS window has no native title bar (see desktop main); leave room for the traffic lights.
if (navigator.userAgent.includes('Macintosh')) document.documentElement.dataset.titlebar = 'inset';

const readMemorySource = (conversationId: string) => window.wivyn.getConversation(conversationId);

function App() {
  const { pins, setPin, reorderPins, retryPin, stageResult, health, snapshot, connected, draft, setDraft, unknown, sending, error, submit, conversations, selected, select, create, update } = useConversation();
  const [reportViews] = useState(() => new Map<string, { skills: ReturnType<typeof createTaskReportMemory>; proactive: ReturnType<typeof createProactiveReportMemory> }>());
  let reports = reportViews.get(selected);
  if (!reports) { reports = { skills: createTaskReportMemory(), proactive: createProactiveReportMemory() }; reportViews.set(selected, reports); }
  const [savedTaskTargets, setSavedTaskTargets] = useState<Record<string, TaskBinding>>({});
  const { target: actionTarget, focusOnOpen, openAction, closeAction } = useActionNavigation(() =>
    document.querySelector<HTMLElement>('.memory-content:not([hidden]) button:not(:disabled):not([aria-disabled="true"])')
      ?? (proactiveOpen ? proactiveButton.current : capabilitiesButton.current));
  const stagedFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const destination = stagedFocus.current;
    if (!destination) return;
    stagedFocus.current = null;
    if (destination === selected && !capabilitiesOpen && !proactiveOpen && !memoryOpen && !actionTarget && connected) document.getElementById('message')?.focus({ preventScroll: true });
  });
  function referenceResult(result: TaskResult) {
    const outcome = stageResult(result, selected);
    if (outcome.status === 'staged') {
      stagedFocus.current = outcome.conversationId;
      setCapabilitiesOpen(false); setProactiveOpen(false);
    }
    return outcome;
  }
  const panel = useShellStore(state => state.panel);
  const capabilitiesOpen = panel === 'capabilities';
  const proactiveOpen = panel === 'proactive';
  const memoryOpen = panel === 'memories';
  function setCapabilitiesOpen(open: boolean) { if (open) useShellStore.getState().setPanel('capabilities'); else if (useShellStore.getState().panel === 'capabilities') useShellStore.getState().setPanel(null); }
  function setProactiveOpen(open: boolean) { if (open) useShellStore.getState().setPanel('proactive'); else if (useShellStore.getState().panel === 'proactive') useShellStore.getState().setPanel(null); }
  function setMemoryOpen(open: boolean) { if (open) useShellStore.getState().setPanel('memories'); else if (useShellStore.getState().panel === 'memories') useShellStore.getState().setPanel(null); }
  const proactiveButton = useRef<HTMLButtonElement>(null);
  const lastNavigation = useRef<string | null>(null);
  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const state = await window.wivyn.desktopStatus(); if (!stopped && state.navigation && state.navigation !== lastNavigation.current) { lastNavigation.current = state.navigation; setProactiveOpen(true); setCapabilitiesOpen(false); setMemoryOpen(false); } } catch {}
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    };
    void poll(); return () => { stopped = true; clearTimeout(timer); };
  }, []);
  const [memoryLocked, setMemoryLocked] = useState(false);
  const capabilitiesButton = useRef<HTMLButtonElement>(null);
  const memoryButton = useRef<HTMLButtonElement>(null);
  const [memoryClient] = useState(() => window.wivyn.memory);
  const [conversationFilter, setConversationFilter] = useState('');
  const findOpen = useShellStore(state => state.findOpen);
  const orderedConversations = orderConversations(conversations, pins.confirmed);
  const visibleConversations = filterConversations(orderedConversations, conversationFilter);
  const orderedPins = orderedConversations.filter(item => pins.confirmed?.conversationIds.includes(item.conversationId)).map(item => item.conversationId);
  const current = conversations.find(item => item.conversationId === selected);
  const ready = connected && health?.agent === 'ready' && !current?.archived && snapshot?.conversationId === selected;
  const status = connected && !snapshot ? 'Opening conversation' : !connected ? snapshot ? 'Engine disconnected' : 'Connecting to Engine' : health?.agent === 'ready' ? 'Engine ready' : health?.agent === 'not_configured' ? 'Model not configured' : 'Model unavailable';
  const detail = !connected ? snapshot ? 'History and your draft remain here. Reopen Wivyn to reconnect.' : 'Opening your local conversation.' : current?.archived ? 'Archived · Restore to send a new message' : !ready ? 'History is readable. Configure a model and reopen Wivyn to send.' : sending ? 'Confirming admission…' : unknown ? 'Admission unknown — original request retained.' : 'Local history · Sends to configured provider';
  const panelOpen = memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget;
  const launcherDisabled = panelOpen;
  return <DesktopShell sidebar={
    <AppSidebar filter={conversationFilter} onFilter={setConversationFilter}
      count={!conversations.length ? 'Conversations loading / unavailable' : `${visibleConversations.length} of ${conversations.length} conversations`}
      empty={conversations.length > 0 && !visibleConversations.length}
      outside={current && !visibleConversations.some(item => item.conversationId === selected) ? current.title : null}
      createDisabled={!!actionTarget || memoryLocked || !health || health.agent === 'unavailable'} onCreate={() => { void create(); }}
      inbox={{ ref: proactiveButton, disabled: launcherDisabled || !selected, onOpen: () => setProactiveOpen(true) }}
      memories={{ ref: memoryButton, disabled: launcherDisabled, onOpen: () => setMemoryOpen(true) }}
      skills={{ ref: capabilitiesButton, disabled: launcherDisabled, onOpen: () => setCapabilitiesOpen(true) }}
      pinStatus={(pins.message || pins.saving || pins.uncertain) && <p className="conversation-pin-status px-2 pb-1 text-xs leading-relaxed text-subtle-foreground" role="status" aria-live="polite">{pins.message}{pins.orderUncertain && ` Original desired order: ${pins.orderUncertain.conversationIds.join(", ")}.`}{pins.uncertain && ` Original conversation: ${conversations.find(item => item.conversationId === pins.uncertain!.conversationId)?.title ?? pins.uncertain.conversationId} (${pins.uncertain.conversationId}); desired state: ${pins.uncertain.pinned ? 'pinned' : 'unpinned'}.`}</p>}>
      <SavedConversations items={visibleConversations} orderedPins={orderedPins} pins={pins} selected={selected} selectionDisabled={!!actionTarget || memoryLocked} connected={connected} filter={conversationFilter} onSelect={select} onReorder={input => { void reorderPins(input); }} />
    </AppSidebar>
  } header={
    <ConversationHeader current={current} conversationId={snapshot?.conversationId} visible={!!snapshot} disabled={!!actionTarget || memoryLocked} findOpen={findOpen}
      onFind={() => useShellStore.getState().requestFind()}
      onRename={title => { if (current) void update({ action: 'rename', conversationId: current.conversationId, title }); }}
      onArchive={archived => { if (current) void update({ action: 'archive', conversationId: current.conversationId, archived }); }}
      pinControls={current && <ConversationPinControls pins={pins} pinned={pins.confirmed?.conversationIds.includes(current.conversationId) ?? false}
        disabled={!!actionTarget || memoryLocked || !connected} onSet={pinned => { void setPin({ conversationId: current.conversationId, pinned }); }}
        onRetry={() => { void retryPin(); }} />} />
  }>
    {proactiveOpen && <div className="memory-content min-h-0 flex-1 overflow-y-auto" hidden={!!actionTarget} inert={!!actionTarget}><ProactivePanel reportMemory={reports.proactive} referenceDestination={`${current?.title ?? 'Unavailable'} (${selected})`} onTaskTarget={target => {
      // Every accepted handoff is a new destination intent, including the same
      // public task pair. Back alone never runs this callback and retains Find.
      const skills = reportViews.get(selected)?.skills;
      if (skills) { skills.lookup = { status: 'idle', result: null }; skills.reading.current = null; }
      setSavedTaskTargets(current => ({ ...current, [selected]: target }));
    }} key={selected} conversationId={selected} connected={connected} onLocked={setMemoryLocked}
      onBack={() => { setProactiveOpen(false); requestAnimationFrame(() => proactiveButton.current?.focus()); }}
      onReference={referenceResult}
      onAction={openAction} /></div>}
    {capabilitiesOpen && <div className="memory-content min-h-0 flex-1 overflow-y-auto" hidden={!!actionTarget} inert={!!actionTarget}><CapabilityManager reportMemory={reports.skills} referenceDestination={`${current?.title ?? 'Unavailable'} (${selected})`} onReference={referenceResult} onClearTaskTarget={() => setSavedTaskTargets(current => { const next = { ...current }; delete next[selected]; return next; })} taskTarget={savedTaskTargets[selected]} onAction={openAction} key={selected} conversationId={selected} connected={connected} onBack={() => { setCapabilitiesOpen(false); requestAnimationFrame(() => capabilitiesButton.current?.focus()); }} /></div>}
    {memoryOpen ? <div className="memory-content min-h-0 flex-1 overflow-y-auto" hidden={!!actionTarget} inert={!!actionTarget}><MemoryManager readSource={readMemorySource} connected={connected} automaticMemory={window.wivyn.automaticMemory} key={current?.conversationId ?? 'unattributed'} client={memoryClient} onLockedChange={setMemoryLocked} {...(current ? { selectedConversationId: current.conversationId } : {})} onBack={() => { setMemoryOpen(false); requestAnimationFrame(() => memoryButton.current?.focus()); }} /></div> : null}
    {actionTarget && <div className="memory-content min-h-0 flex-1 overflow-y-auto"><ActionDestination focusOnOpen={focusOnOpen} target={actionTarget} connected={connected} onBack={closeAction} /></div>}
    <div className="conversation-content flex min-h-0 flex-1 flex-col data-[hidden=true]:hidden" data-hidden={panelOpen} inert={panelOpen} aria-hidden={panelOpen}>
      <Transcript active={!panelOpen} snapshot={snapshot} awaitingAdmission={unknown} conversationId={selected} />
      <Composer draft={draft} onDraft={setDraft} onSubmit={submit} unknown={unknown} canSend={ready && !sending && !!draft.trim()} ready={ready} status={status} detail={detail} error={error} />
    </div>
  </DesktopShell>;
}
createRoot(document.getElementById('root')!).render(<Presentation><App /></Presentation>);
