import { RoutineSchema, RoutineDefinitionSchema, CapabilitySelectionSchema, RoutineProposalSchema, RoutineProposalViewSchema } from '@wivyn/contracts';
import { validateAllowance } from '../tasks/manual-configuration.js';
import type { AllowanceText, AllowanceField } from '../tasks/manual-configuration.js';
import type { ProactiveClient, Routine, RoutineProposalView } from '@wivyn/contracts';
export type Definition = Pick<Routine, 'conversationId' | 'title' | 'content' | 'schedule' | 'capabilities' | 'budget'>;
type Choice = Definition['capabilities'][number];
export type RepairDraft = { value: Definition; fields: AllowanceText; routineId: string; expectedRevision: number; identity: string };
type Conflict = { identity: string; routineId: string; conversationId: string; expectedRevision: number; proposalId: string };
export type RevisionInspection = { status: 'idle' | 'loading' | 'ready' | 'unavailable'; current: Routine | null; message: string };
const emptyInspection = (): RevisionInspection => ({ status: 'idle', current: null, message: '' });
export type RepairState = { conflict: Conflict | null; inspection: RevisionInspection; draft: RepairDraft | null; choices: Choice[]; status: 'idle' | 'loading' | 'ready' | 'unavailable' };
const copy = <T,>(value: T): T => structuredClone(value);
export const sameCapability = (a: Choice, b: Choice) => a.id === b.id && a.label === b.label;
export const unavailableSelections = (state: RepairState) => state.draft?.value.capabilities.filter(c => !state.choices.some(v => sameCapability(c, v))) ?? [];
/** Window-only draft ownership survives panel remount; mutation settlement is independent of views. */
export function createRepairSession() {
  let draft: RepairDraft | null = null;
  let conflict: Conflict | null = null;
  let presentation: symbol | null = null;
  let operation: (() => Promise<void>) | null = null;
  let execution: symbol | null = null;
  const listeners = new Set<(settled?: { draft: RepairDraft; preview: RoutineProposalView; presentation: symbol | null }) => void>();
  return {
    draft: () => draft,
    conflict: () => conflict,
    rejectProposal(captured: RepairDraft, proposalId: string) {
      if (draft !== captured || !(captured.expectedRevision > 0)) return;
      conflict = { identity: captured.identity, routineId: captured.routineId, conversationId: captured.value.conversationId, expectedRevision: captured.expectedRevision, proposalId };
      for (const listener of listeners) listener();
    },
    presentation: () => presentation,
    operation: () => operation,
    execution: () => execution,
    beginExecution(value: () => Promise<void>) {
      if (execution || operation && operation !== value) return null;
      execution = Symbol('routine mutation execution'); for (const listener of listeners) listener(); return execution;
    },
    finishExecution(token: symbol) { if (execution === token) { execution = null; for (const listener of listeners) listener(); } },
    retain(value: () => Promise<void>) { if (operation && operation !== value) return false; operation = value; for (const listener of listeners) listener(); return true; },
    release(value: () => Promise<void>) { if (operation === value) { operation = null; for (const listener of listeners) listener(); } },
    attach(value: symbol | null) { presentation = value; },
    set(value: RepairDraft | null) {
      if (!value || value.identity !== draft?.identity || value.expectedRevision !== draft?.expectedRevision) conflict = null;
      draft = value; for (const listener of listeners) listener(); },
    settle(captured: RepairDraft, preview: RoutineProposalView, presentation: symbol | null) { if (draft === captured) { draft = null; conflict = null; for (const listener of listeners) listener({ draft: captured, preview, presentation }); } },
    subscribe(listener: (settled?: { draft: RepairDraft; preview: RoutineProposalView; presentation: symbol | null }) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export function createRoutineRepair(client: Pick<ProactiveClient, 'capabilities' | 'propose' | 'proposal'> & Partial<Pick<ProactiveClient, 'routine'>>, session: ReturnType<typeof createRepairSession>, present: (value: RoutineProposalView) => void, options: { blocked?: () => boolean } = {}) {
  let state: RepairState = { conflict: session.conflict(), inspection: emptyInspection(), draft: session.draft(), choices: [], status: 'idle' };
  let inspectionGeneration = 0;
  let inspectedDraft: RepairDraft | null = null;
  let epoch = 0; let alive = true, connected = true; let view = Symbol('routine repair view');
  session.attach(view);
  const listeners = new Set<() => void>();
  function publish(patch: Partial<RepairState>) { state = { ...state, ...patch }; for (const listener of listeners) listener(); }
  function clearInspection() { inspectionGeneration++; inspectedDraft = null; publish({ inspection: emptyInspection() }); }
  const unsubscribe = session.subscribe(settled => {
    const show = settled && alive && connected && settled.presentation === view && session.presentation() === view && state.draft === settled.draft;
    if (state.draft !== session.draft() || session.operation() || session.execution()) { inspectionGeneration++; inspectedDraft = null; state = { ...state, inspection: emptyInspection() }; }
    publish({ draft: session.draft(), conflict: session.conflict() });
    if (show) present(settled.preview);
  });
  const recoverable = () => !options.blocked?.() && alive && connected && !!state.draft && !!state.conflict && state.draft.identity === state.conflict.identity && state.draft.routineId === state.conflict.routineId && state.draft.value.conversationId === state.conflict.conversationId && state.draft.expectedRevision === state.conflict.expectedRevision && !session.operation() && !session.execution();
  const editable = () => alive && connected && !!state.draft;
  function valid() { return editable() && !options.blocked?.() && !session.operation() && !session.execution() && state.status === 'ready' && !unavailableSelections(state).length && !!validatedDefinition(); }
  function validatedDefinition() {
    const draft = state.draft; if (!draft) return null;
    const { budget } = validateAllowance(draft.fields);
    if (!budget) return null;
    const result = RoutineDefinitionSchema.safeParse({ ...draft.value, budget });
    return result.success ? result.data : null;
  }
  return {
    state: () => state,
    invalidatePresentation() { clearInspection(); view = Symbol('routine repair navigation'); session.attach(alive && connected ? view : null); },
    canInspectRevision: recoverable,
    canAdoptRevision: () => recoverable() && state.inspection.status === 'ready' && !!state.inspection.current && inspectedDraft === state.draft,
    cancelInspection: clearInspection,
    async inspectRevision() {
      if (!recoverable()) return;
      const captured = state.draft!, conflict = state.conflict, version = ++inspectionGeneration;
      inspectedDraft = null;
      const current = () => recoverable() && version === inspectionGeneration && state.draft === captured && state.conflict === conflict;
      publish({ inspection: { status: 'loading', current: null, message: 'Reading the exact current saved routine. Your retained edits are unchanged…' } });
      try {
        if (!client.routine) throw new Error('unavailable');
        const found = RoutineSchema.parse(await client.routine({ routineId: captured.routineId }));
        if (!current()) return;
        if (found.routineId !== captured.routineId || found.conversationId !== captured.value.conversationId || found.revision <= captured.expectedRevision || found.status === 'ended') throw new Error('ineligible');
        inspectedDraft = captured;
        publish({ inspection: { status: 'ready', current: copy(found), message: 'Current saved definition inspected. Your retained edits still target their earlier revision until you explicitly prepare them below.' } });
      } catch {
        if (current()) publish({ inspection: { status: 'unavailable', current: null, message: 'Could not verify a newer editable revision of this exact routine and source. Your edits are retained. Retry Inspect current saved plan; ended, unknown or unavailable routines cannot be adopted.' } });
      }
    },
    adoptRevision() {
      if (!recoverable() || state.inspection.status !== 'ready' || !state.inspection.current || inspectedDraft !== state.draft) return false;
      const expectedRevision = state.inspection.current.revision;
      // Change only the concurrency target. Never reconstruct edits from saved values.
      session.set({ ...state.draft!, expectedRevision });
      publish({ inspection: { status: 'idle', current: null, message: `Retained edits now target inspected revision ${expectedRevision}. Correct any invalid fields, request a fresh Review, then separately confirm the exact preview to change the saved plan.` } });
      return true;
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    open(value: Routine | RoutineProposalView['proposal']) {
      if (!alive || !connected) return;
      epoch++;
      const { conversationId, title, content, schedule, capabilities, budget } = value;
      session.set({ value: copy({ conversationId, title, content, schedule, capabilities, budget }), fields: { modelRequests: String(budget.modelRequests), toolCalls: String(budget.toolCalls), durationMs: String(budget.durationMs) }, routineId: value.routineId, expectedRevision: 'revision' in value ? value.revision : value.expectedRevision, identity: crypto.randomUUID() });
      publish({ choices: [], status: 'idle' });
    },
    change(value: Definition) {
      if (!editable() || value.conversationId !== state.draft!.value.conversationId) return;
      session.set({ ...state.draft!, value: copy(value) });
    },
    field(key: AllowanceField, text: string) {
      if (!editable()) return;
      session.set({ ...state.draft!, fields: { ...state.draft!.fields, [key]: text } });
    },
    toggle(choice: Choice, checked: boolean) {
      if (!editable()) return;
      const draft = state.draft!;
      const selected = draft.value.capabilities.filter(c => !sameCapability(c, choice));
      if (checked) {
        if (state.status !== 'ready' || !state.choices.some(c => sameCapability(c, choice)) || selected.some(c => c.id === choice.id) || selected.length >= 64) return;
        selected.push({ ...choice });
      }
      session.set({ ...draft, value: { ...draft.value, capabilities: selected } });
    },
    cancel() { if (!editable()) return; epoch++; session.set(null); },
    connection(value: boolean) { if (value === connected) return; connected = value; epoch++; clearInspection(); view = Symbol('routine repair connection'); session.attach(connected ? view : null); publish({ status: 'unavailable' }); },
    dispose() { alive = false; epoch++; clearInspection(); if (session.presentation() === view) session.attach(null); unsubscribe(); listeners.clear(); },
    async refresh() {
      if (!editable()) return;
      const version = ++epoch; const identity = state.draft!.identity;
      const current = () => alive && connected && version === epoch && state.draft?.identity === identity;
      publish({ status: 'loading' });
      try {
        const found = await client.capabilities();
        if (!current()) return;
        if (found.length > 64 || new Set(found.map(c => c.id)).size !== found.length || found.some(c => !CapabilitySelectionSchema.safeParse(c).success)) throw new Error('invalid_discovery');
        publish({ choices: copy(found), status: 'ready' });
      } catch { if (current()) publish({ status: 'unavailable' }); }
    },
    canReview: valid,
    review() {
      if (!valid()) return null;
      const captured = state.draft!;
      const definition = validatedDefinition(); if (!definition) return null;
      // Every deliberate review is fresh. Retained execute retries close over only this frozen input.
      const input = copy({ ...definition, proposalId: crypto.randomUUID(), routineId: captured.routineId, expectedRevision: captured.expectedRevision });
      Object.freeze(input.budget); Object.freeze(input.schedule);
      if (input.schedule.kind === 'weekly') Object.freeze(input.schedule.weekdays);
      input.capabilities.forEach(Object.freeze); Object.freeze(input.capabilities); Object.freeze(input);
      return { input, async execute() {
        const presentation = session.presentation();
        let reply;
        try { reply = await client.propose(input); }
        catch (error) {
          // Only a definite rejection by propose establishes eligibility. Lookup/unknown
          // failures can follow persistence and keep their original operation custody.
          if (error instanceof Error && error.message === 'conflict' && presentation !== null && session.presentation() === presentation) session.rejectProposal(captured, input.proposalId);
          throw error;
        }
        let preview: RoutineProposalView;
        // Persistence may have succeeded even if lookup failed. Keep the original operation.
        try {
          const proposal = RoutineProposalSchema.parse(reply);
          const { digest: _digest, expiresAt: _expiry, proposalId, routineId, expectedRevision, ...value } = proposal;
          const normalized = RoutineDefinitionSchema.parse(definition);
          if (proposalId !== input.proposalId || routineId !== input.routineId || expectedRevision !== input.expectedRevision || JSON.stringify(value) !== JSON.stringify(normalized)) throw new Error();
          preview = RoutineProposalViewSchema.parse(await client.proposal({ proposalId: input.proposalId }));
          if (JSON.stringify(preview.proposal) !== JSON.stringify(proposal)) throw new Error();
        }
        catch { throw new Error('runtime_unavailable'); }
        session.settle(captured, preview, presentation);
      } };
    },
  };
}
