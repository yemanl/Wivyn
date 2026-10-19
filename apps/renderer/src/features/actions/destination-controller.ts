import type { ActionDecision, ActionResult, CapabilityBridge } from '@wivyn/contracts';

export type ActionTarget = { conversationId: string; proposalId: string };
export type ActionClient = Pick<CapabilityBridge, 'actions' | 'decide' | 'resume'>;
export type ActionView = {
  target: ActionTarget | null; result: ActionResult | null;
  phase: 'loading' | 'ready' | 'unavailable'; guarded: boolean; uncertain: boolean; message: string;
};
const key = (t: ActionTarget) => `${t.conversationId}/${t.proposalId}`;
const same = (a: ActionTarget, b: ActionTarget) => key(a) === key(b);
const immutable = (a: ActionResult, b: ActionResult) => JSON.stringify(a.proposal) === JSON.stringify(b.proposal);
export type ActionValidation = (value: unknown) => ActionResult;

/** Window-only operation identity shared by exact and general reviews. Never stores retry closures. */
export function createActionSession(client: ActionClient, validate: ActionValidation) {
  const operations = new Map<string, { running: boolean; uncertain: boolean; original: ActionResult; ack: ActionResult | null }>();
  const confirmed = new Map<string, ActionResult>();
  const guarded = (result: ActionResult) => operations.has(key(result.proposal)) || (!!confirmed.get(key(result.proposal)) && JSON.stringify(confirmed.get(key(result.proposal))) !== JSON.stringify(result));
  const listeners = new Set<() => void>();
  let version = 0;
  const emit = () => { version++; for (const listener of listeners) listener(); };
  return {
    version: () => version,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    operation(target: ActionTarget) { return operations.get(key(target)); },
    validate,
    guarded,
    observe(result: ActionResult) {
      const prior = confirmed.get(key(result.proposal));
      const rank = (status: ActionResult['status']) => status === 'proposed' ? 0 : status === 'approved' ? 1 : status === 'executing' ? 2 : 3;
      if (prior && (!immutable(prior, result) || rank(prior.status) > rank(result.status) || (rank(prior.status) === 3 && prior.status !== result.status))) throw new Error('unavailable');
      const op = operations.get(key(result.proposal));
      if (op) {
        if (!immutable(result, op.original)) throw new Error('unavailable');
        if (!op.running) operations.delete(key(result.proposal));
      }
      confirmed.set(key(result.proposal), result);
    },
    async mutate(result: ActionResult, decision: ActionDecision['decision'] | 'resume') {
      const p = result.proposal;
      if (guarded(result) || (decision === 'resume' ? result.status !== 'approved' : result.status !== 'proposed')) return;
      const op = { running: true, uncertain: false, original: structuredClone(result), ack: null as ActionResult | null };
      operations.set(key(p), op); emit();
      const input = { schemaVersion: 1 as const, conversationId: p.conversationId, proposalId: p.proposalId, proposalDigest: p.proposalDigest };
      try {
        const reply = validate(await (decision === 'resume' ? client.resume(input) : client.decide({ ...input, decision })));
        if (!immutable(result, reply)) throw new Error('unavailable');
        op.ack = reply; confirmed.set(key(p), reply);
      } catch { op.uncertain = true; }
      finally { op.running = false; emit(); }
      // Only a subsequent exact authoritative read releases the guard, even after a valid ACK.
    },
  };
}
export type ActionSession = ReturnType<typeof createActionSession>;

/** One destination's read lifetime. Session outlives this controller and any panel subscription. */
export function createActionDestination(client: ActionClient, session: ActionSession, publish: (state: ActionView) => void) {
  let alive = true, connected = false, epoch = 0;
  let state: ActionView = { target: null, result: null, phase: 'loading', guarded: true, uncertain: false, message: '' };
  const update = (patch: Partial<ActionView>) => { state = { ...state, ...patch }; if (alive) publish(state); };
  async function refresh() {
    const target = state.target;
    if (!alive || !connected || !target) return;
    const version = ++epoch, mutation = session.version();
    const op = session.operation(target);
    if (op?.running) { update({ guarded: true, message: 'Waiting for the exact Action operation. No operation will be replayed.' }); return; }
    update({ guarded: true, phase: 'loading', uncertain: !!op?.uncertain, message: op?.uncertain ? 'Reply unknown. Reading exact authoritative state without repeating the operation.' : '' });
    try {
      const raw = await client.actions(target.conversationId);
      if (!alive || !connected || version !== epoch || mutation !== session.version()) return;
      if (!Array.isArray(raw) || raw.length > 128) throw new Error('unavailable');
      const rows = raw.map(session.validate);
      if (rows.some(r => r.proposal.conversationId !== target.conversationId) || new Set(rows.map(r => r.proposal.proposalId)).size !== rows.length) throw new Error('unavailable');
      const result = rows.find(r => same(r.proposal, target));
      if (!result || (state.result && !immutable(state.result, result))) throw new Error('unavailable');
      session.observe(result);
      update({ result, phase: 'ready', guarded: false, uncertain: false, message: '' });
    } catch {
      if (alive && connected && version === epoch && mutation === session.version()) update({ phase: 'unavailable', guarded: true, message: `${op?.uncertain ? 'Decision or resume reply remains unknown. ' : op?.ack ? `Recorded ${op.ack.status} reply. ` : ''}Exact file action unavailable. Refresh this destination to reconcile; no other proposal is substituted.` });
    }
  }
  const unsubscribe = session.subscribe(() => {
    if (!alive || !state.target) return;
    epoch++;
    const op = session.operation(state.target);
    update({ guarded: true, uncertain: !!op?.uncertain, result: op?.ack ?? state.result });
    void refresh();
  });
  return {
    state: () => state,
    open(target: ActionTarget) {
      epoch++;
      update({ target: { conversationId: target.conversationId, proposalId: target.proposalId }, result: session.operation(target)?.ack ?? null, phase: connected ? 'loading' : 'unavailable', guarded: true, uncertain: !!session.operation(target)?.uncertain, message: '' });
      return refresh();
    },
    connection(value: boolean) {
      if (value === connected) return;
      connected = value; epoch++;
      update({ guarded: true, phase: 'unavailable', message: value ? 'Refresh the exact Action to verify current state.' : 'Engine disconnected. Displayed preview and status are last-confirmed; decisions and resume are unavailable.' });
    },
    refresh,
    async mutate(decision: ActionDecision['decision'] | 'resume', displayed: (ActionTarget & { proposalDigest: string }) | null = state.result?.proposal ?? null) {
      if (!alive || !connected || state.guarded || !state.result || !state.target || !same(state.result.proposal, state.target) || !displayed || !same(displayed, state.target) || displayed.proposalDigest !== state.result.proposal.proposalDigest) return;
      await session.mutate(state.result, decision);
    },
    dispose() { alive = false; epoch++; unsubscribe(); },
  };
}
