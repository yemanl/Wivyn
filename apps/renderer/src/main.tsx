import { Input } from './components/ui/input';
import { SavedConversations } from './SavedConversations';
import { Presentation } from './Presentation';
import { Button } from '@/components/ui/button';
import { PromptInput, PromptInputHeader, PromptInputFooter, PromptInputTextarea } from './components/ai-elements/prompt-input';
import { ArrowUp, RotateCcw, Plus, Inbox, BookOpen, Blocks } from 'lucide-react';
import { DesktopShell } from './DesktopShell';
import { Sidebar, SidebarHeader, SidebarContent, SidebarFooter, SidebarMenu, SidebarMenuItem, SidebarMenuButton } from './components/ui/sidebar';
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
import { CONVERSATION_FILTER_LIMIT, filterConversations } from './conversation-filter';
import './theme.css';
import './components/work-row.css';
import './features/tasks/task-surfaces.css';
import './components/presentation.css';
import './components/pin-sorting.css';
import './conversation.css';
import './components/owner-confirmation.css';
import './feature-surfaces.css';
declare global { interface Window { wivyn: DesktopBridge } }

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
  const [rename, setRename] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [conversationFilter, setConversationFilter] = useState('');
  const filterComposing = useRef(false);
  const orderedConversations = orderConversations(conversations, pins.confirmed);
  const visibleConversations = filterConversations(orderedConversations, conversationFilter);
  const orderedPins = orderedConversations.filter(item => pins.confirmed?.conversationIds.includes(item.conversationId)).map(item => item.conversationId);
  const current = conversations.find(item => item.conversationId === selected);
  const ready = connected && health?.agent === 'ready' && !current?.archived && snapshot?.conversationId === selected;
  const status = connected && !snapshot ? 'Opening conversation' : !connected ? snapshot ? 'Engine disconnected' : 'Connecting to Engine' : health?.agent === 'ready' ? 'Engine ready' : health?.agent === 'not_configured' ? 'Model not configured' : 'Model unavailable';
  const detail = !connected ? snapshot ? 'History and your draft remain here. Reopen Wivyn to reconnect.' : 'Opening your local conversation.' : current?.archived ? 'Archived · Restore to send a new message' : !ready ? 'History is readable. Configure a model and reopen Wivyn to send.' : sending ? 'Confirming admission…' : unknown ? 'Admission unknown — original request retained.' : 'Local history · Sends to configured provider';
  return <DesktopShell sidebar={
    <aside className="conversation-sidebar" aria-label="Conversations"><Sidebar collapsible="none" variant="inset">
      <SidebarHeader><h1>Wivyn</h1>
      <Button variant="outline" size="sm" type="button" onClick={() => { setConversationFilter(''); void create(); }} disabled={!!actionTarget || memoryLocked || !health || health.agent === 'unavailable'}><Plus aria-hidden="true" size={16} />New conversation</Button>
      </SidebarHeader>
      <SidebarContent>
      <div className="conversation-filter" onCompositionStart={() => { filterComposing.current = true; }} onCompositionEnd={() => { filterComposing.current = false; }} onKeyDown={event => {
        // Own Escape even during composition so the transcript Find stays intact.
        if (event.key !== 'Escape' && event.key !== 'Enter') return;
        event.stopPropagation();
        if (filterComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.target instanceof HTMLButtonElement) event.preventDefault();
          return;
        }
        if (event.key === 'Escape') { event.preventDefault(); setConversationFilter(''); }
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
      }}>
        <label htmlFor="conversation-filter">Filter conversations</label>
        <Input id="conversation-filter" type="text" autoComplete="off" maxLength={CONVERSATION_FILTER_LIMIT} value={conversationFilter} aria-describedby="conversation-filter-count" onChange={event => setConversationFilter(event.target.value)} />
        <Button variant="outline" size="sm" type="button" onClick={() => { if (!filterComposing.current) setConversationFilter(''); }}>Clear conversation filter</Button>
      </div>
      <p id="conversation-filter-count" className="conversation-filter-count" role="status" aria-live="polite">{!conversations.length ? 'Conversations loading / unavailable' : `${visibleConversations.length} of ${conversations.length} conversations`}</p>
      {conversations.length > 0 && !visibleConversations.length && <p>No matching conversations</p>}
      {current && !visibleConversations.some(item => item.conversationId === selected) && <p className="conversation-filter-outside">Current conversation is outside the filter: {current.title}</p>}
      <SavedConversations items={visibleConversations} orderedPins={orderedPins} pins={pins} selected={selected} selectionDisabled={!!actionTarget || memoryLocked} connected={connected} filter={conversationFilter} onSelect={select} onReorder={input => { void reorderPins(input); }} />
      </SidebarContent>
      <SidebarFooter>
        <div className="conversation-management">
      {current && <div className="conversation-actions">
        <Button variant="outline" size="sm" type="button" disabled={!!actionTarget || memoryLocked} onClick={() => { setRename(selected); setTitle(current.title); }}>Rename</Button>
        <Button variant="outline" size="sm" type="button" disabled={!!actionTarget || memoryLocked} onClick={() => void update({ action: 'archive', conversationId: current.conversationId, archived: !current.archived })}>{current.archived ? 'Restore' : 'Archive'}</Button>
        <ConversationPinControls pins={pins} pinned={pins.confirmed?.conversationIds.includes(current.conversationId) ?? false}
          disabled={!!actionTarget || memoryLocked || !connected} onSet={pinned => { void setPin({ conversationId: current.conversationId, pinned }); }}
          onRetry={() => { void retryPin(); }} />
        {rename === selected && <form onSubmit={event => { event.preventDefault(); if (title.trim()) { void update({ action: 'rename', conversationId: current.conversationId, title }); setRename(null); } }}>
          <label htmlFor="conversation-title">Conversation title</label><Input id="conversation-title" maxLength={100} value={title} onChange={event => setTitle(event.target.value)} autoFocus required />
          <Button variant="outline" size="sm" type="submit">Save title</Button><Button variant="outline" size="sm" type="button" onClick={() => setRename(null)}>Cancel</Button>
        </form>}
      </div>}
      {(pins.message || pins.saving || pins.uncertain) && <p className="conversation-pin-status" role="status" aria-live="polite">{pins.message}{pins.orderUncertain && ` Original desired order: ${pins.orderUncertain.conversationIds.join(", ")}.`}{pins.uncertain && ` Original conversation: ${conversations.find(item => item.conversationId === pins.uncertain!.conversationId)?.title ?? pins.uncertain.conversationId} (${pins.uncertain.conversationId}); desired state: ${pins.uncertain.pinned ? 'pinned' : 'unpinned'}.`}</p>}
        </div>
        <nav aria-label="Workspace panels"><SidebarMenu>
        <SidebarMenuItem><SidebarMenuButton ref={capabilitiesButton} type="button" onClick={() => setCapabilitiesOpen(true)} disabled={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget}><Blocks aria-hidden="true" /><span>Skills & actions</span></SidebarMenuButton></SidebarMenuItem>
        <SidebarMenuItem><SidebarMenuButton ref={memoryButton} type="button" onClick={() => setMemoryOpen(true)} disabled={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget}><BookOpen aria-hidden="true" /><span>Memories</span></SidebarMenuButton></SidebarMenuItem>
        <SidebarMenuItem><SidebarMenuButton ref={proactiveButton} type="button" disabled={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget || !selected} onClick={() => setProactiveOpen(true)}><Inbox aria-hidden="true" /><span>Routines & inbox</span></SidebarMenuButton></SidebarMenuItem></SidebarMenu></nav></SidebarFooter>
    </Sidebar></aside>
  } header={
    <header className="context-bar">
      {snapshot && <span className="active-context" aria-label="Current conversation">{current?.title ?? 'Conversation'}</span>}
      {snapshot && <details className="conversation-info"><summary aria-label="Conversation information">Info</summary>
        <div className="info-panel"><strong>Saved conversation</strong><p>Conversation ID</p><span aria-label="Conversation ID">{snapshot.conversationId}</span><p>History is stored locally and restored when you reopen Wivyn.</p><p>When you send a message using an online model, your message and conversation context may be sent to your configured model provider.</p></div>
      </details>}
    </header>
  }>
    {proactiveOpen && <div className="memory-content" hidden={!!actionTarget} inert={!!actionTarget}><ProactivePanel reportMemory={reports.proactive} referenceDestination={`${current?.title ?? 'Unavailable'} (${selected})`} onTaskTarget={target => {
      // Every accepted handoff is a new destination intent, including the same
      // public task pair. Back alone never runs this callback and retains Find.
      const skills = reportViews.get(selected)?.skills;
      if (skills) { skills.lookup = { status: 'idle', result: null }; skills.reading.current = null; }
      setSavedTaskTargets(current => ({ ...current, [selected]: target }));
    }} key={selected} conversationId={selected} connected={connected} onLocked={setMemoryLocked}
      onBack={() => { setProactiveOpen(false); requestAnimationFrame(() => proactiveButton.current?.focus()); }}
      onReference={referenceResult}
      onAction={openAction} /></div>}
    {capabilitiesOpen && <div className="memory-content" hidden={!!actionTarget} inert={!!actionTarget}><CapabilityManager reportMemory={reports.skills} referenceDestination={`${current?.title ?? 'Unavailable'} (${selected})`} onReference={referenceResult} onClearTaskTarget={() => setSavedTaskTargets(current => { const next = { ...current }; delete next[selected]; return next; })} taskTarget={savedTaskTargets[selected]} onAction={openAction} key={selected} conversationId={selected} connected={connected} onBack={() => { setCapabilitiesOpen(false); requestAnimationFrame(() => capabilitiesButton.current?.focus()); }} /></div>}
    {memoryOpen ? <div className="memory-content" hidden={!!actionTarget} inert={!!actionTarget}><MemoryManager readSource={readMemorySource} connected={connected} automaticMemory={window.wivyn.automaticMemory} key={current?.conversationId ?? 'unattributed'} client={memoryClient} onLockedChange={setMemoryLocked} {...(current ? { selectedConversationId: current.conversationId } : {})} onBack={() => { setMemoryOpen(false); requestAnimationFrame(() => memoryButton.current?.focus()); }} /></div> : null}
    {actionTarget && <div className="memory-content"><ActionDestination focusOnOpen={focusOnOpen} target={actionTarget} connected={connected} onBack={closeAction} /></div>}
    <div className="conversation-content" data-hidden={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget} inert={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget} aria-hidden={memoryOpen || capabilitiesOpen || proactiveOpen || !!actionTarget}>
    <Transcript active={!memoryOpen && !capabilitiesOpen && !proactiveOpen && !actionTarget} snapshot={snapshot} awaitingAdmission={unknown} conversationId={selected} />
    <footer className="writing-dock">
      <div className="composer-column">
        <div className="connection" role="status" aria-live="polite"><span className={`status-dot ${ready ? 'ready' : ''}`} aria-hidden="true" /><strong>{status}</strong><span className="status-detail">{detail}</span></div>
        <PromptInput className="composer" maxFiles={0} onSubmit={async () => { await submit(); }}>
          <PromptInputHeader><label htmlFor="message">Message</label></PromptInputHeader>
          <PromptInputTextarea onPaste={undefined} rows={2} id="message" aria-describedby="composer-help" placeholder={unknown ? undefined : 'Write a message…'} value={draft} readOnly={unknown} maxLength={4000} autoFocus onChange={event => setDraft(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); void submit(); }
          }} />
          <PromptInputFooter className="composer-actions"><span id="composer-help">{unknown ? 'Original message retained for safe retry' : 'Enter to send · Shift+Enter for a new line'}</span>
            <Button type="submit" disabled={!ready || sending || !draft.trim()}>{unknown ? 'Retry admission' : 'Send'}{unknown ? <RotateCcw aria-hidden="true" size={12} /> : <ArrowUp aria-hidden="true" size={12} />}</Button>
          </PromptInputFooter>
        </PromptInput>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </footer></div>
  </DesktopShell>;
}
createRoot(document.getElementById('root')!).render(<Presentation><App /></Presentation>);
