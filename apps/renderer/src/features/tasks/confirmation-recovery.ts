import { sameTaskConfirmation } from './confirmation-identity.js';
import type { TaskConfirmationClient, ReviewedTaskAdmission, TaskAdmissionComparison } from '@wivyn/contracts';
export type ConfirmationSettlement = { input: ReviewedTaskAdmission; admitted: boolean };
type Binding = Pick<ReviewedTaskAdmission, 'conversationId' | 'taskId' | 'requestId'>;
export type ConfirmationState = {
  ready: boolean; summaries: Binding[]; input: ReviewedTaskAdmission | null;
  phase: 'idle' | 'checking' | 'matched' | 'absent' | 'retrying' | 'unavailable' | 'uncertain';
  message: string; settled?: ConfirmationSettlement; verifiedAdmitted: ReviewedTaskAdmission | null;
};
/** No admission is sent by discovery, inspection, reconciliation or connection changes. */
export function createConfirmationRecovery(client: TaskConfirmationClient, onSettled: (outcome: ConfirmationSettlement) => void = () => {}) {
  let value: ConfirmationState = { ready: false, summaries: [], input: null, phase: 'idle', message: '', verifiedAdmitted: null };
  let generation = 0; let discovery = 0; let connected = true; let busy = false; let uncertain = false;
  let inspecting: Binding | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ConfirmationState>) => { value = { ...value, ...patch }; for (const l of listeners) l(); };
  const admittedNotice = () => value.verifiedAdmitted ? `The exact task was admitted. Task: ${value.verifiedAdmitted.taskId}. Source conversation: ${value.verifiedAdmitted.conversationId}. ` : '';
  const uncertaintyNotice = () => admittedNotice() + 'Confirmation persistence is uncertain. Local cleanup is unresolved. New task confirmation is blocked; quit and reopen Wivyn to reread local custody. No power-loss survival is promised.';
  function failure(error: unknown) {
    uncertain ||= error instanceof Error && error.message === 'confirmation_uncertain';
    set({ phase: uncertain ? 'uncertain' : 'unavailable', message: uncertain ? uncertaintyNotice()
      : value.verifiedAdmitted ? admittedNotice() + 'Local confirmation cleanup is unresolved. Recovery is unavailable; refresh before cleanup and do not submit this admission again.'
      : 'Confirmation recovery is unavailable. The original confirmation remains unresolved; refresh before retry, cleanup or replacement.' });
  }
  async function refresh() {
    const token = ++discovery;
    try { const summaries = await client.summaries(); if (token === discovery && connected) {
      const selected = value.input;
      if (selected && !summaries.some(e => e.conversationId === selected.conversationId && e.taskId === selected.taskId && e.requestId === selected.requestId)) {
        generation++; set({ input: null, verifiedAdmitted: null, phase: 'idle', message: 'The selected confirmation is no longer retained. Refresh and inspect a saved binding before another decision.' });
      }
      set({ ready: true, summaries });
    } }
    catch (e) { if (token === discovery && connected) { generation++; set({ ready: false }); failure(e); } }
  }
  async function reconcile(input = value.input) {
    if (!input || !connected || busy || uncertain) return;
    const token = ++generation; set({ input, phase: 'checking', message: 'Checking the exact saved confirmation. Inspection does not submit work.' });
    try {
      const proof = await client.reconcile(input);
      if (token !== generation || !connected) return;
      if (!sameTaskConfirmation(proof.input, input) || proof.disposition === 'absent' && value.verifiedAdmitted && sameTaskConfirmation(value.verifiedAdmitted, input)) throw new Error();
      if (proof.disposition === 'matched') set({ verifiedAdmitted: input });
      set({ phase: proof.disposition, message: proof.disposition === 'matched'
        ? 'Verified admitted: the exact saved confirmation matches Engine authority. No admission was resent. Acknowledge to remove only its local recovery record.'
        : 'Verified absent: this saved confirmation has not been admitted. Reopening sent no work. Explicitly retry the original confirmation or cancel the retained confirmation before a fresh review.' });
    } catch (e) { if (token === generation && connected) failure(e); }
  }
  async function inspect(binding: Binding) {
    if (!connected || busy || uncertain) return;
    inspecting = { conversationId: binding.conversationId, taskId: binding.taskId, requestId: binding.requestId };
    if (value.verifiedAdmitted && (value.verifiedAdmitted.taskId !== binding.taskId || value.verifiedAdmitted.conversationId !== binding.conversationId || value.verifiedAdmitted.requestId !== binding.requestId)) set({ verifiedAdmitted: null });
    const token = ++generation; set({ input: null, phase: 'checking', message: 'Reading saved confirmation…' });
    try {
      const input = await client.read(binding);
      if (token !== generation || !connected) return;
      if (input.conversationId !== binding.conversationId || input.taskId !== binding.taskId || input.requestId !== binding.requestId) throw new Error();
      set({ input }); await reconcile(input);
    } catch (e) { if (token === generation && connected) failure(e); }
  }
  async function act(kind: 'retry' | 'acknowledge' | 'release') {
    const input = value.input;
    if (!input || !connected || busy || uncertain || (kind === 'acknowledge' ? value.phase !== 'matched' : value.phase !== 'absent')) return;
    busy = true; const token = ++generation;
    let refused = false;
    set({ phase: kind === 'retry' ? 'retrying' : 'checking', message: kind === 'retry' ? 'Retrying the original saved confirmation…' : 'Checking authority and saving exact cleanup…' });
    try {
      if (kind === 'acknowledge') await client.acknowledge({ input, disposition: 'matched' });
      else await client[kind](input);
      if (kind !== 'retry') onSettled({ input, admitted: kind === 'acknowledge' });
      if (token !== generation || !connected) {
        // A remounted view gets a new read, never an obsolete operation's view state.
        if (kind !== 'retry' && connected) await refresh();
        return;
      }
      if (kind !== 'retry') set({ verifiedAdmitted: null, settled: { input, admitted: kind === 'acknowledge' }, input: null, phase: 'idle', summaries: value.summaries.filter(e => !(e.taskId === input.taskId && e.requestId === input.requestId && e.conversationId === input.conversationId)), message: kind === 'release' ? 'The absent confirmation was released. A fresh task requires a new review.' : 'Exact admitted confirmation acknowledged; local cleanup saved.' });
    } catch (e) {
      refused = kind === 'retry' && e instanceof Error && ['policy_denied', 'capacity', 'provider_unavailable', 'connection_required', 'not_stopped'].includes(e.message);
      if (token === generation && connected) failure(e);
    }
    finally { busy = false; }
    if (token === generation && connected && kind === 'retry') {
      await reconcile(input);
      if (refused && value.phase === 'absent') set({ message: 'The Engine refused this confirmation under current policy. ' + value.message });
    }
    if (connected) await refresh();
  }
  return {
    state: () => value, subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    blocked(origin: string) { return !value.ready || uncertain || value.summaries.some(e => e.conversationId === origin); },
    recordAdmitted(proof: TaskAdmissionComparison, cleanupError?: unknown) {
      // This internal session event comes only after the admission controller
      // accepts exact matched proof. It never retargets an inspected envelope.
      if (proof.disposition !== 'matched' || value.input && !sameTaskConfirmation(value.input, proof.input)) return;
      if (!value.input && value.phase === 'checking' && inspecting && (inspecting.conversationId !== proof.input.conversationId || inspecting.taskId !== proof.input.taskId || inspecting.requestId !== proof.input.requestId)) return;
      generation++; // Fence an older read of the same envelope before adopting exact proof.
      const input = structuredClone(proof.input);
      discovery++; // An older discovery reply cannot discard newly accepted proof.
      set({ input, verifiedAdmitted: input, phase: uncertain ? 'uncertain' : connected ? 'checking' : 'unavailable' });
      set({ message: uncertain ? uncertaintyNotice() : admittedNotice() + 'Local confirmation cleanup is pending.' + (connected ? '' : ' Engine disconnected.') });
      if (cleanupError !== undefined) failure(cleanupError);
    },
    refresh, inspect, reconcile, retry: () => act('retry'), acknowledge: () => act('acknowledge'), release: () => act('release'),
    connection(next: boolean) { connected = next; generation++; discovery++; if (uncertain) { set({ phase: 'uncertain', message: uncertaintyNotice() + (next ? '' : ' Engine disconnected.') }); return; } if (next && value.phase === 'unavailable') set(value.input ? { phase: 'unavailable', message: admittedNotice() + 'Reconnected. Reconcile the exact saved confirmation before another decision.' } : { phase: 'idle', message: '' }); if (!next) set({ phase: 'unavailable', message: admittedNotice() + 'Engine disconnected. Saved review remains readable; reconciliation and decisions are disabled.' }); },
  };
}
