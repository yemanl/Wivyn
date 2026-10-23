import { ArrowDown, ChevronDown, ChevronUp, X } from 'lucide-react';
import { Button } from './components/ui/button';
import { Textarea } from './components/ui/textarea';
import { useShellStore } from './shell-store';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Conversation, ConversationContent } from './components/ai-elements/conversation';
import { Message, MessageContent } from './components/ai-elements/message';
import type { StickToBottomContext } from 'use-stick-to-bottom';
import type { ReactNode } from 'react';
import { FIND_QUERY_LIMIT, findTranscript, messageKey } from './transcript-find';
import { CapabilityActivity } from './Activity';
import type { Snapshot } from '@wivyn/contracts';

export function Transcript({ snapshot: suppliedSnapshot, awaitingAdmission, conversationId, active }: { conversationId: string; snapshot: Snapshot | undefined; awaitingAdmission: boolean; active: boolean }) {
  const snapshot = suppliedSnapshot?.conversationId === conversationId ? suppliedSnapshot : undefined;
  const input = useRef<HTMLTextAreaElement>(null);
  const activeMark = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const searchReading = useRef(false);
  const emptyFind = { conversationId, open: false, query: '', selected: '', navigation: 0 };
  const [find, setFind] = useState(emptyFind);
  // Reset before committing a different conversation, including its loading frame.
  if (find.conversationId !== conversationId) setFind(emptyFind);
  const currentFind = find.conversationId === conversationId ? find : emptyFind;
  const { open, query } = currentFind;
  const matches = useMemo(() => findTranscript(snapshot, conversationId, query), [snapshot, conversationId, query]);
  const selectedIndex = Math.max(0, matches.ordered.findIndex(match => match.id === currentFind.selected));
  const selectedId = matches.ordered[selectedIndex]?.id;
  function openFind() { setFind(state => ({ ...state, open: true })); input.current?.focus(); }
  function closeFind() { setFind(emptyFind); composing.current = false; document.getElementById('find-launcher')?.focus(); }
  function navigate(direction: number) {
    if (!matches.ordered.length) return;
    const index = (selectedIndex + direction + matches.ordered.length) % matches.ordered.length;
    setFind(state => ({ ...state, selected: matches.ordered[index]!.id, navigation: state.navigation + 1 }));
  }
  useEffect(() => {
    if (!active) return;
    const shortcut = (event: KeyboardEvent) => {
      if (composing.current || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && open) { event.preventDefault(); closeFind(); }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault(); openFind();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [active, conversationId, open]);
  useLayoutEffect(() => { if (open && active) input.current?.focus(); }, [open, active]);
  const findRequests = useShellStore(state => state.findRequests);
  const handledRequests = useRef(findRequests);
  useEffect(() => {
    if (findRequests === handledRequests.current) return;
    handledRequests.current = findRequests;
    if (active) openFind();
  }, [findRequests, active]);
  useEffect(() => { useShellStore.getState().setFindOpen(active && open); }, [active, open]);
  useLayoutEffect(() => {
    if (selectedId) setFind(state => state.selected === selectedId ? state : { ...state, selected: selectedId });
  }, [selectedId]);
  function highlight(text: string, key: string) {
    const occurrences = matches.messages.get(key);
    if (!occurrences) return text;
    const nodes: ReactNode[] = [];
    let offset = 0;
    for (const match of occurrences) {
      nodes.push(text.slice(offset, match.start));
      nodes.push(<mark key={match.id} className="rounded-[3px] bg-find/35 text-inherit data-[active=true]:bg-find-active data-[active=true]:text-find-active-foreground" data-find-id={match.id} data-active={match.id === selectedId}
        ref={match.id === selectedId ? activeMark : undefined} aria-current={match.id === selectedId ? 'true' : undefined}>{text.slice(match.start, match.end)}</mark>);
      offset = match.end;
    }
    nodes.push(text.slice(offset));
    return nodes;
  }
  const scroller = useRef<HTMLElement>(null);
  const conversationContext = useRef<StickToBottomContext>(null);
  // The library exposes its scroller through context; retain the existing accessible region and reading owner.
  useLayoutEffect(() => {
    const node = conversationContext.current?.scrollRef.current ?? null;
    scroller.current = node;
    if (node) { node.tabIndex = 0; node.setAttribute('role', 'region'); node.setAttribute('aria-label', 'Scrollable conversation'); }
  }, []);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const positions = useRef(new Map<string, { top: number; follow: boolean }>());
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = positions.current.get(conversationId);
    searchReading.current = false; composing.current = false;
    follow.current = saved?.follow ?? true; setAway(!follow.current);
    if (element) element.scrollTop = saved?.top ?? 0;
  }, [conversationId]);
  const requests = snapshot?.requests;
  // Polling creates fresh snapshots; only durable content changes should move the viewport.
  const content = requests?.map(request => `${request.requestId}:${request.outcome.status}`).join('|');
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
    else if (element && conversationId) element.scrollTop = positions.current.get(conversationId)?.top ?? element.scrollTop;
  }, [content, conversationId]);
  // Only explicit query/navigation actions scroll. Polls and newly committed
  // answers update marks without moving the reader or taking keyboard focus.
  useLayoutEffect(() => {
    const element = scroller.current;
    const mark = activeMark.current;
    if (!active || !query || !element) return;
    searchReading.current = true; follow.current = false; setAway(true);
    const viewport = element.getBoundingClientRect();
    const target = mark?.getBoundingClientRect();
    // Scroll this viewport only; scrollIntoView can also move the workspace.
    if (target && (target.top < viewport.top || target.bottom > viewport.bottom)) {
      element.scrollTop += target.top - viewport.top - Math.max(0, (element.clientHeight - target.height) / 2);
    }
    positions.current.set(conversationId, { top: element.scrollTop, follow: false });
  }, [query, currentFind.navigation, conversationId]);
  function latest() {
    searchReading.current = false;
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
    follow.current = true; setAway(false);
    if (element) positions.current.set(conversationId, { top: element.scrollTop, follow: true });
  }
  return <section className="transcript relative flex min-h-0 flex-1 flex-col" aria-label="Transcript">
    {open && <div className="transcript-find absolute top-2 right-5 z-10 flex items-center gap-1 rounded-lg border border-input bg-popover p-1 pl-3 shadow-lg" role="search" aria-label="Find in conversation" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
      if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFind(); }
      if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); event.stopPropagation(); navigate(event.shiftKey ? -1 : 1); }
    }}>
      <label htmlFor="transcript-query" className="sr-only">Find saved text</label>
      <Textarea ref={input} id="transcript-query" rows={1} placeholder="Find" maxLength={FIND_QUERY_LIMIT} value={query} onChange={event => {
        if (event.target.value.length <= FIND_QUERY_LIMIT) setFind(state => ({ ...state, query: event.target.value, selected: '', navigation: state.navigation + 1 }));
      }} aria-describedby="find-count" className="h-7 min-h-7 w-48 resize-none overflow-hidden border-0 bg-transparent px-0 py-1 text-sm leading-5 shadow-none [field-sizing:fixed] focus-visible:ring-0 dark:bg-transparent" />
      <span id="find-count" role="status" aria-live="polite" className="px-1 text-xs whitespace-nowrap text-subtle-foreground tabular-nums">{!snapshot ? 'History loading / unavailable' : !query ? 'Enter text to find' : !matches.ordered.length ? 'No matches' : `${selectedIndex + 1} of ${matches.ordered.length}`}</span>
      <Button variant="ghost" size="icon-sm" type="button" aria-label="Previous" disabled={!matches.ordered.length} onClick={() => navigate(-1)}><ChevronUp aria-hidden="true" /></Button>
      <Button variant="ghost" size="icon-sm" type="button" aria-label="Next" disabled={!matches.ordered.length} onClick={() => navigate(1)}><ChevronDown aria-hidden="true" /></Button>
      <Button variant="ghost" size="icon-sm" type="button" aria-label="Close Find" onClick={closeFind}><X aria-hidden="true" /></Button>
    </div>}
    <Conversation className="conversation-stream min-h-0 flex-1" initial={false} resize="instant" contextRef={conversationContext}
      targetScrollTop={(_, { scrollElement }) => scrollElement.scrollTop} onScrollCapture={event => {
      const element = scroller.current;
      if (!element || event.target !== element) return;
      follow.current = !searchReading.current && element.scrollHeight - element.scrollTop - element.clientHeight < 48;
      positions.current.set(conversationId, { top: element.scrollTop, follow: follow.current });
      setAway(!follow.current);
    }}>
      <ConversationContent scrollClassName="history-scroll [scrollbar-gutter:stable_both-edges] overscroll-contain focus-visible:outline-none" className="reading-column mx-auto block w-full max-w-[760px] px-8 pt-8 pb-12">
        {!requests?.length && <div className="empty-state flex min-h-[50vh] flex-col items-center justify-center gap-2 text-center">
          <h2 className="text-lg font-medium text-foreground">{awaitingAdmission ? 'Checking your message' : snapshot ? 'No messages yet' : 'Opening conversation'}</h2>
          <p className="max-w-xs text-sm leading-relaxed text-subtle-foreground">{awaitingAdmission ? 'Your original message is retained below until its saved state is confirmed.' : snapshot ? 'Write a message below. This conversation stays here when you return.' : 'Loading your saved history.'}</p>
        </div>}
        <ol aria-label="Conversation history" className="flex flex-col gap-10">{requests?.map(request => <li className="turn flex flex-col gap-6" key={request.requestId}>
          <Message from="user" className="max-w-[85%]"><MessageContent className="message user-message px-4 py-2.5 text-[15px] leading-[1.7] text-muted-foreground group-[.is-user]:text-muted-foreground" role="article" aria-label="Your message">
            <h2 className="sr-only">You</h2><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{highlight(request.message, messageKey(request.requestId, 'user'))}</p>
          </MessageContent></Message>
          <Message from="assistant" className="max-w-full"><MessageContent className={`message assistant-message ${request.outcome.status} w-full text-[15px] leading-[1.75]`} role="article" aria-label="Wivyn response">
            <h2 className="sr-only">Wivyn</h2>
            {request.outcome.status === 'answered' ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{highlight(request.outcome.answer, messageKey(request.requestId, 'assistant'))}</p> : request.outcome.status === 'failed' ?
              <div className="outcome flex flex-col gap-1 text-[13px]"><strong className="font-medium text-destructive">Provider failed</strong><p className="text-subtle-foreground">No answer was saved. Your message is in history; you can send a new message.</p></div> :
              <div className="outcome text-[13px]"><span aria-hidden="true" className="text-shimmer font-medium">Thinking…</span><strong className="sr-only">Admitted — awaiting committed answer</strong><p className="sr-only">Your message is saved. The reply will appear when complete.</p></div>}
          </MessageContent></Message>
        </li>)}</ol>
        {conversationId && <CapabilityActivity key={conversationId} conversationId={conversationId} />}
      </ConversationContent>
    </Conversation>
    {away && <Button variant="secondary" size="sm" className="latest-button absolute bottom-4 left-1/2 -translate-x-1/2 shadow-lg" type="button" onClick={latest}>Latest messages <ArrowDown aria-hidden="true" /></Button>}
  </section>;
}
