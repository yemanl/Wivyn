import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DesktopConversationSchema, HealthSchema, SubmissionSchema } from '@wivyn/contracts';
import type { DesktopBridge, Health, Snapshot, Submission } from '@wivyn/contracts';
import './style.css';
declare global { interface Window { wivyn: DesktopBridge } }

function App() {
  const [health, setHealth] = useState<Health>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const retained = useRef<Submission | null>(null);
  const admitted = useRef(new Set<string>());
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = HealthSchema.parse(await window.wivyn.getHealth());
        const { snapshot: next, pending } = DesktopConversationSchema.parse(await window.wivyn.getConversation());
        if (stopped) return;
        setHealth(status); setSnapshot(next); setConnected(true);
        for (const request of next.requests) admitted.current.add(request.requestId);
        if (!retained.current && pending) { retained.current = pending; setDraft(pending.message); setUnknown(true); }
        const input = retained.current;
        if (input && next.conversationId === input.conversationId && next.requests.some(request => request.requestId === input.requestId && request.message === input.message)) {
          retained.current = null; setDraft(''); setUnknown(false); setError('');
        }
      } catch { if (!stopped) setConnected(false); }
      if (!stopped) timer = setTimeout(() => { void poll(); }, 300);
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
  async function submit() {
    if (!snapshot || !connected || health?.agent !== 'ready' || sending) return;
    let input: Submission;
    try { input = retained.current ?? SubmissionSchema.parse({ schemaVersion: 1, conversationId: snapshot.conversationId, requestId: crypto.randomUUID(), message: draft }); }
    catch { setError('Enter 1–4,000 characters.'); return; }
    retained.current = input; setDraft(input.message); setUnknown(true); setSending(true); setError('');
    try { await window.wivyn.submitMessage(input); }
    catch {
      if (!admitted.current.has(input.requestId)) setError('Admission unknown. Your original request is retained; reconnect to reconcile or retry.');
    } finally { setSending(false); }
  }
  const status = !connected ? 'Engine disconnected' : health?.agent === 'ready' ? 'Engine ready' : health?.agent === 'not_configured' ? 'Model not configured. History is readable; sending is disabled.' : 'Model unavailable. Sending is disabled.';
  return <main>
    <h1>Wivyn</h1>
    <p role="status">{status}</p>
    {snapshot && <p>Conversation: <span aria-label="Conversation ID">{snapshot.conversationId}</span></p>}
    <ol aria-label="Conversation history">{snapshot?.requests.map(request => <li key={request.requestId}>
      <p><strong>You:</strong> {request.message}</p>
      <p><strong>{request.outcome.status === 'answered' ? 'Assistant:' : 'State:'}</strong> {request.outcome.status === 'answered' ? request.outcome.answer : request.outcome.status === 'failed' ? 'Provider failed' : 'Admitted — awaiting committed answer'}</p>
    </li>)}</ol>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label htmlFor="message">Message</label>
      <textarea id="message" value={draft} readOnly={unknown} maxLength={4000} onChange={event => setDraft(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); }
      }} />
      <button type="submit" disabled={!connected || health?.agent !== 'ready' || sending || !draft.trim()}>{unknown ? 'Retry admission' : 'Send'}</button>
    </form>
    {unknown && <p role="status">Admission unknown — original request retained.</p>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
