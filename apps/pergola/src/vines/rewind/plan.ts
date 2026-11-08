import type { RewindPlan, RewindResult } from '@wivyn/accord';

/** A path as the owner reads it: relative to the conversation's project when it is inside it. */
export const shownPath = (path: string, cwd: string | null) => cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;

/** How much going back undoes. */
export const scopeOf = (plan: RewindPlan) => plan.turns > 1 ? `撤回这一轮和之后的 ${plan.turns - 1} 轮。` : '撤回这一轮。';

/** What going back did, in one line. */
export function outcomeOf(result: RewindResult): string {
  const done = [
    ...(result.restored.length ? [`恢复了 ${result.restored.length} 个文件`] : []),
    ...(result.conversationId ? ['从这里开了一个新对话'] : []),
  ];
  return done.length ? `${done.join('，')}。` : '文件已经是当时的样子。';
}
