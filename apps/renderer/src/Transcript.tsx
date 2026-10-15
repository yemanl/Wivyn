import { useLayoutEffect, useRef, useState } from 'react';
import { CapabilityActivity } from './Capabilities';
import type { Snapshot } from '@wivyn/contracts';

export function Transcript({ snapshot, awaitingAdmission, conversationId }: { conversationId: string; snapshot: Snapshot | undefined; awaitingAdmission: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const positions = useRef(new Map<string, { top: number; follow: boolean }>());
  useLayoutEffect(() => {
    const element = scroller.current;
    const saved = positions.current.get(conversationId);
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
  function latest() {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
    follow.current = true; setAway(false);
  }
  return <section className="transcript" aria-label="Transcript">
    <div className="history-scroll" ref={scroller} tabIndex={0} role="region" aria-label="Scrollable conversation" onScroll={event => {
      const element = event.currentTarget;
      follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
      positions.current.set(conversationId, { top: element.scrollTop, follow: follow.current });
      setAway(!follow.current);
    }}>
      <div className="reading-column">
        {!requests?.length && <div className="empty-state">
          <h2>{awaitingAdmission ? 'Checking your message' : snapshot ? 'No messages yet' : 'Opening conversation'}</h2>
          <p>{awaitingAdmission ? 'Your original message is retained below until its saved state is confirmed.' : snapshot ? 'Write a message below. This conversation stays here when you return.' : 'Loading your saved history.'}</p>
        </div>}
        <ol aria-label="Conversation history">{requests?.map(request => <li className="turn" key={request.requestId}>
          <article className="message user-message" aria-label="Your message">
            <h2>You</h2><p>{request.message}</p>
          </article>
          <article className={`message assistant-message ${request.outcome.status}`} aria-label="Wivyn response">
            <h2>Wivyn</h2>
            {request.outcome.status === 'answered' ? <p>{request.outcome.answer}</p> : request.outcome.status === 'failed' ?
              <div className="outcome"><strong>Provider failed</strong><p>No answer was saved. Your message is in history; you can send a new message.</p></div> :
              <div className="outcome"><strong>Admitted — awaiting committed answer</strong><p>Your message is saved. The reply will appear when complete.</p></div>}
          </article>
        </li>)}</ol>
        {conversationId && <CapabilityActivity key={conversationId} conversationId={conversationId} />}
      </div>
    </div>
    {away && <button className="latest-button" type="button" onClick={latest}>Latest messages <span aria-hidden="true">↓</span></button>}
  </section>;
}
