import { prepareResultDraft } from './features/tasks/result-staging';
import type { ResultStagingDisposition } from './features/tasks/result-staging';
import { ConversationPinsController } from './conversation-pins';
import { useEffect, useRef, useState } from 'react';
import { DesktopSubmitResultSchema, DesktopConversationListSchema, ConversationMetadataSchema, DesktopConversationSchema, HealthSchema, SubmissionSchema } from '@wivyn/contracts';
import type { ConversationMetadata, ConversationUpdate, Health, Snapshot, Submission, TaskResult } from '@wivyn/contracts';

export function useConversation() {
  const [pins, setPins] = useState<import('./conversation-pins').PinPresentation>({ available: false, saving: false, retryEligible: false, message: 'Loading pin state…' });
  const [pinController] = useState(() => new ConversationPinsController(window.wivyn.pins, setPins));
  const [health, setHealth] = useState<Health>();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [conversations, setConversations] = useState<ConversationMetadata[]>([]);
  const [selected, setSelected] = useState('');
  const [connected, setConnected] = useState(false);
  const [draft, setDraftState] = useState('');
  const [unknown, setUnknown] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [selectionWarning, setSelectionWarning] = useState('');
  const selectedRef = useRef(selected);
  const snapshots = useRef(new Map<string, Snapshot>());
  const drafts = useRef(new Map<string, string>());
  const retained = useRef(new Map<string, Submission>());
  const references = useRef(new Map<string, string>());
  const admitted = useRef(new Set<string>());
  const creationId = useRef<string | null>(null);
  const inFlight = useRef(new Set<string>());
  function setDraft(value: string) { drafts.current.set(selectedRef.current, value); setDraftState(value); }
  function stageResult(result: TaskResult, destination = selectedRef.current): ResultStagingDisposition {
    const id = selectedRef.current;
    const plan = prepareResultDraft(result, {
      conversationId: id, available: destination === id && connected && snapshot?.conversationId === id && !!conversations.find(item => item.conversationId === id && !item.archived),
      retained: retained.current.has(id), sending: inFlight.current.has(id), draft: drafts.current.get(id) ?? '',
    });
    if (plan.status !== 'prepared') return plan;
    references.current.set(id, plan.resultId); setDraft(plan.message);
    return { status: 'staged', conversationId: id };
  }
  function select(id: string) {
    if (id === selectedRef.current) return;
    selectedRef.current = id; setSelected(id);
    void window.wivyn.selectConversation(id).catch(() => { if (selectedRef.current === id) setError('Could not save the selected conversation.'); });
    setSnapshot(snapshots.current.get(id)); setDraftState(retained.current.get(id)?.message ?? drafts.current.get(id) ?? '');
    setUnknown(retained.current.has(id)); setSending(inFlight.current.has(id)); setError('');
  }
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const selectionAtStart = selectedRef.current;
      try {
        const status = HealthSchema.parse(await window.wivyn.getHealth());
        const list = DesktopConversationListSchema.parse(await window.wivyn.listConversations());
        if (stopped || selectionAtStart !== selectedRef.current) return;
        setConversations(list.conversations);
        setSelectionWarning(list.selectionWarning ? 'Selection preference unavailable. Using a fallback; the original file is preserved.' : '');
        let id = selectedRef.current || list.selectedConversationId || '';
        if (!list.conversations.some(item => item.conversationId === id)) {
          id = (list.conversations.find(item => !item.archived) ?? list.conversations[0])!.conversationId;
        }
        if (id !== selectedRef.current) select(id);
        const { snapshot: next, pending } = DesktopConversationSchema.parse(await window.wivyn.getConversation(id));
        if (stopped || id !== selectedRef.current) return;
        if (next.conversationId !== id) throw new Error('Invalid conversation response');
        snapshots.current.set(id, next);
        setHealth(status); setSnapshot(next); setConnected(true);
        // Pin errors remain independent of valid history/chat connectivity.
        void pinController.read();
        for (const request of next.requests) admitted.current.add(`${id}:${request.requestId}`);
        if (!retained.current.has(id) && pending) { retained.current.set(id, pending); setDraftState(pending.message); setUnknown(true); }
        const input = retained.current.get(id);
        if (input && next.requests.some(request => request.requestId === input.requestId && request.message === input.message)) {
          retained.current.delete(id); references.current.delete(id); drafts.current.delete(id); setDraftState(''); setUnknown(false); setError('');
        }
      } catch { if (!stopped) { setConnected(false); pinController.disconnected(); } }
      finally { if (!stopped) timer = setTimeout(() => { void poll(); }, 300); }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);
  async function submit() {
    if (!snapshot || snapshot.conversationId !== selectedRef.current || !connected || health?.agent !== 'ready' || conversations.find(item => item.conversationId === selectedRef.current)?.archived || inFlight.current.has(selectedRef.current)) return;
    let input: Submission;
    try { input = retained.current.get(selectedRef.current) ?? SubmissionSchema.parse({ schemaVersion: 1, conversationId: snapshot.conversationId, requestId: crypto.randomUUID(), message: draft }); }
    catch { setError('Enter 1–4,000 characters.'); return; }
    const id = input.conversationId;
    retained.current.set(id, input); setDraft(input.message); setUnknown(true); inFlight.current.add(id); setSending(true); setError('');
    try {
      const resultId = references.current.get(id);
      if (resultId) await window.wivyn.proactive.reference({ resultId, conversationId: id, requestId: input.requestId });
      const result = DesktopSubmitResultSchema.parse(await window.wivyn.submitMessage(input));
      if ('code' in result) {
        retained.current.delete(id);
        if (id === selectedRef.current) {
          setUnknown(false);
          setError('Pending journal full (64 conversations). Message was not sent or saved; edit your draft and retry after reconciling pending requests. This draft will not survive quit.');
        }
      }
    }
    catch {
      if (id === selectedRef.current && !admitted.current.has(`${id}:${input.requestId}`)) setError('Admission unknown. Keep this window open; reconnect to reconcile or retry the original request.');
    } finally { inFlight.current.delete(id); if (id === selectedRef.current) setSending(false); }
  }
  async function create() {
    try {
      creationId.current ??= crypto.randomUUID();
      const entry = ConversationMetadataSchema.parse(await window.wivyn.createConversation(creationId.current));
      creationId.current = null;
      setConversations(items => items.some(item => item.conversationId === entry.conversationId) ? items : [...items, entry]); select(entry.conversationId);
    } catch { setError('Could not confirm conversation creation. Reconnect and retry with the same identity.'); }
  }
  async function update(input: ConversationUpdate) {
    try {
      const entry = ConversationMetadataSchema.parse(await window.wivyn.updateConversation(input));
      setConversations(items => items.map(item => item.conversationId === entry.conversationId ? entry : item));
    } catch { setError('Could not update conversation.'); }
  }
  return { pins, setPin: (input: import('@wivyn/contracts').ConversationPinSet) => pinController.set(input), reorderPins: (input: import('@wivyn/contracts').ConversationPinsReorder) => pinController.reorder(input), retryPin: () => pins.orderUncertain ? pinController.reorder(pins.orderUncertain, true) : pins.uncertain ? pinController.set(pins.uncertain, true) : Promise.resolve(), stageResult, health, snapshot, connected, draft, setDraft, unknown, sending, error: error || selectionWarning, submit, conversations, selected, select, create, update };
}
