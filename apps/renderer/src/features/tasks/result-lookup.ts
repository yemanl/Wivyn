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
  let state: ResultLookupState = { status: 'idle', result: null };
  function emit(next: ResultLookupState) { state = next; publish(next); }
  async function load(target: ResultTarget) {
    const version = ++epoch;
    emit({ status: 'loading', result: null });
    try {
      const result = await read(target.resultId);
      if (version !== epoch) return;
      if (!matchesResultTarget(result, target)) throw new Error('unavailable');
      emit({ status: 'ready', result });
    } catch {
      if (version === epoch) emit({ status: 'unavailable', result: null });
    }
  }
  return {
    invalidate() { epoch++; emit({ status: 'idle', result: null }); },
    /** Fence pending reads while keeping only the current confirmed answer readable. */
    suspend() { epoch++; if (state.status === 'loading') emit({ status: 'unavailable', result: null }); },
    load,
    /** A later detail reply may open once, only while no newer selection/invalidation exists. */
    defer() {
      const version = epoch;
      return (target: ResultTarget): Promise<void> => version === epoch ? load(target) : Promise.resolve();
    },
  };
}
