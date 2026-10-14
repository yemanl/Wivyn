import { useEffect, useRef, useState } from 'react';
import { DesktopConversationSchema, HealthSchema, SubmissionSchema } from '@wivyn/contracts';
import type { Health, Snapshot, Submission } from '@wivyn/contracts';

export function useConversation() {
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
  return { health, snapshot, connected, draft, setDraft, unknown, sending, error, submit };
}
