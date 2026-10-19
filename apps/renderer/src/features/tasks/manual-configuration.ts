import type { ExecutionBudget, ProactiveClient } from '@wivyn/contracts';
type Choice = Awaited<ReturnType<ProactiveClient['capabilities']>>[number];
type Review = Parameters<ProactiveClient['admit']>[0];
export type ManualSource = Pick<Review, 'conversationId' | 'content' | 'retryOf'>;
export const allowanceFields = ['modelRequests', 'toolCalls', 'durationMs'] as const;
export type AllowanceField = typeof allowanceFields[number];
export type AllowanceText = Record<AllowanceField, string>;
const bounds = { modelRequests: [1, 32], toolCalls: [0, 128], durationMs: [1000, 3600000] } as const;
export function validateAllowance(fields: AllowanceText) {
  const errors: Partial<AllowanceText> = {}; const values = {} as ExecutionBudget;
  for (const key of allowanceFields) {
    // Check the representation before conversion: Number can round fractions or
    // underflow exponent input onto a valid integer boundary.
    const text = fields[key].trim(); const value = /^[0-9]+$/.test(text) ? Number(text) : NaN; const [min, max] = bounds[key];
    if (!Number.isSafeInteger(value) || value < min || value > max) errors[key] = `Enter a whole number from ${min} to ${max}${key === 'durationMs' ? ' milliseconds' : ''}. Use decimal digits only.`;
    else values[key] = value;
  }
  return { errors, budget: Object.keys(errors).length ? null : values };
}
export type ManualConfigurationState = {
  source: ManualSource; fields: AllowanceText; errors: Partial<AllowanceText>;
  choices: Choice[]; selected: Choice[]; initialized: boolean;
  status: 'loading' | 'ready' | 'unavailable'; review: Review | null; message: string;
};
/** Editable text and discovery never share mutable objects with an immutable review. */
export function createManualConfiguration(discover: ProactiveClient['capabilities'], defaults: ExecutionBudget, source: ManualSource, saved?: ManualConfigurationState) {
  if (saved && (saved.source.conversationId !== source.conversationId || saved.source.retryOf !== source.retryOf)) saved = undefined;
  let state: ManualConfigurationState = {
    source: { ...source }, fields: { modelRequests: String(defaults.modelRequests), toolCalls: String(defaults.toolCalls), durationMs: String(defaults.durationMs) },
    errors: {}, choices: [], selected: [], initialized: false, status: 'loading', review: null, message: '',
    ...(saved ? { errors: validateAllowance(saved.fields).errors, fields: { ...saved.fields }, selected: saved.selected.map(c => ({ ...c })), initialized: saved.initialized, choices: saved.choices.map(c => ({ ...c })) } : {}),
  };
  let epoch = 0; let alive = true; let connected = true;
  const listeners = new Set<() => void>();
  function publish(patch: Partial<ManualConfigurationState>) { state = { ...state, ...patch }; for (const listener of listeners) listener(); }
  const editable = () => alive && connected && !state.review;
  function invalidSelections() { return state.selected.filter(c => !state.choices.some(v => c.id === v.id && c.label === v.label)); }
  return {
    state: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin(value: ManualSource) {
      // Settlement may complete after disconnection. Retire local review state
      // even then; editable() still fences discovery, edits and new reviews.
      if (!alive) return;
      epoch++; publish({ source: { ...value }, fields: { modelRequests: String(defaults.modelRequests), toolCalls: String(defaults.toolCalls), durationMs: String(defaults.durationMs) }, errors: {}, choices: [], selected: [], initialized: false, status: connected ? 'loading' : 'unavailable', review: null, message: '' });
    },
    restore(saved: ManualConfigurationState, value: ManualSource) {
      if (!alive) return;
      epoch++; publish({ ...saved, source: { ...value }, fields: { ...saved.fields }, selected: saved.selected.map(c => ({ ...c })), review: null, status: 'unavailable', message: '' });
    },
    content(value: string) { if (editable() && state.source.retryOf === null) publish({ source: { ...state.source, content: value } }); },
    connection(value: boolean) { if (connected === value) return; connected = value; epoch++; if (!state.review) publish({ status: 'unavailable', message: 'Capability discovery unavailable. Refresh capabilities before reviewing.' }); },
    dispose() { alive = false; epoch++; listeners.clear(); },
    cancel() { if (!alive) return; epoch++; publish({ review: null, status: 'unavailable', message: 'Configuration cancelled. Refresh capabilities before another review.' }); },
    edit() { if (!alive) return; epoch++; publish({ review: null, message: '', status: 'unavailable' }); },
    field(key: AllowanceField, text: string) {
      if (!editable()) return;
      const fields = { ...state.fields, [key]: text }; publish({ fields, errors: validateAllowance(fields).errors, message: '' });
    },
    toggle(id: string, checked: boolean) {
      if (!editable()) return;
      const choice = state.choices.find(c => c.id === id);
      const selected = state.selected.filter(c => c.id !== id);
      if (checked && choice) selected.push({ ...choice });
      publish({ selected, message: '' });
    },
    async refresh() {
      if (!editable()) return;
      const version = ++epoch; const captured = state.source;
      const current = () => alive && connected && version === epoch && state.source.conversationId === captured.conversationId && state.source.retryOf === captured.retryOf && !state.review;
      publish({ status: 'loading', message: '' });
      try {
        const found = await discover(); if (!current()) return;
        if (found.length > 64 || new Set(found.map(c => c.id)).size !== found.length) throw new Error('invalid_discovery');
        const choices = found.map(c => ({ ...c })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        publish({ choices, selected: state.initialized ? state.selected : choices.map(c => ({ ...c })), initialized: true, status: 'ready' });
        if (invalidSelections().length) publish({ message: 'Selected capabilities changed or are unavailable. Explicitly deselect those saved choices and choose current capabilities before reviewing.' });
      } catch { if (current()) publish({ status: 'unavailable', message: 'Capability discovery unavailable. Refresh capabilities before reviewing; this is not an empty capability list.' }); }
    },
    review(): Review | null {
      if (!editable()) return null;
      const { errors, budget } = validateAllowance(state.fields);
      if (!budget || state.status !== 'ready' || invalidSelections().length || !state.source.content.trim() || state.source.content.trim().length > 8000) {
        publish({ errors, message: invalidSelections().length ? 'Selected capabilities changed or are unavailable. Explicitly deselect those saved choices before reviewing.' : 'Correct the configuration and refresh unavailable capabilities before reviewing.' }); return null;
      }
      const capabilities = state.selected.map(c => Object.freeze({ ...c })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const review = Object.freeze({ ...state.source, content: state.source.content.trim(), capabilities, budget: Object.freeze({ ...budget }), taskId: crypto.randomUUID(), requestId: crypto.randomUUID() });
      Object.freeze(capabilities); epoch++; publish({ review, errors: {}, message: '' }); return review;
    },
  };
}
