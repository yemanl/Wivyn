import type { TaskResult } from '@wivyn/contracts';
export type ResultLookupState = { status: 'idle' | 'loading' | 'unavailable'; result: null } | { status: 'ready'; result: TaskResult };
export type ResultTarget = { resultId: string; taskId?: string | null; conversationId?: string };
export function matchesResultTarget(result: TaskResult, target: ResultTarget): boolean {
  return result.resultId === target.resultId && (target.taskId === undefined || result.taskId === target.taskId)
    && (target.conversationId === undefined || result.conversationId === target.conversationId);
}
/** One selected destination; invalidation fences pending replies without replay. */
export function createResultLookup(read: (resultId: string) => Promise<TaskResult>, publish: (state: ResultLookupState) => void) {
  let epoch = 0;
  async function load(target: ResultTarget) {
    const version = ++epoch;
    publish({ status: 'loading', result: null });
    try {
      const result = await read(target.resultId);
      if (version !== epoch) return;
      if (!matchesResultTarget(result, target)) throw new Error('unavailable');
      publish({ status: 'ready', result });
    } catch {
      if (version === epoch) publish({ status: 'unavailable', result: null });
    }
  }
  return {
    invalidate() { epoch++; publish({ status: 'idle', result: null }); },
    load,
    /** A later detail reply may open once, only while no newer selection/invalidation exists. */
    defer() {
      const version = epoch;
      return (target: ResultTarget): Promise<void> => version === epoch ? load(target) : Promise.resolve();
    },
  };
}
