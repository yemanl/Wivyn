import { implement, plan, type PlanState } from '@wivyn/accord';
import { emit, params, selection, wait } from '../state';

// ?transcript=plan: the selected conversation plans and has a plan to start.
const planning = new Map<string, Omit<PlanState, 'conversationId'>>(params.get('transcript') === 'plan' && selection.current ? [[selection.current, { on: true, ready: 'call_plan' }]] : []);

export default implement(plan, {
  async read({ conversationId }) { return { conversationId, ...planning.get(conversationId) ?? { on: false, ready: null } }; },
  async set({ conversationId, on }) {
    await wait(300);
    planning.set(conversationId, { on, ready: null });
    emit({ vine: 'plan', event: 'changed', payload: { conversationId } });
    return { conversationId, on, ready: null };
  },
});
