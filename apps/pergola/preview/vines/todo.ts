import { implement, todo } from '@wivyn/accord';
import { plan, todos } from '../specimen-data';
import { params, selection } from '../state';

/** ?transcript=work: Wivyn's task list for the selected conversation; ?transcript=plan: the plan's steps. */
export default implement(todo, {
  async read({ conversationId }) {
    const scenario = conversationId === selection.current ? params.get('transcript') : null;
    return { conversationId, todos: scenario === 'work' ? todos : scenario === 'plan' ? plan.steps.map(content => ({ content, status: 'pending' as const })) : [] };
  },
});
