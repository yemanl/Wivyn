import type { InboxItem } from '@wivyn/contracts';
import { matchesResultTarget } from './result-lookup';
import type { ResultLookupState } from './result-lookup';

/** Window-only presentation, separate from ordinary drafts and admission custody. */
export type ResultReadingMemory = { current: { resultId: string; open: boolean; query: string; occurrence: number; top: number; left: number } | null };
export type TaskReportMemory = { scope: string; lookup: ResultLookupState; reading: ResultReadingMemory };
export type ProactiveReportMemory = {
  lastNavigation: string | null;
  tab: 'routines' | 'inbox' | 'tasks' | 'settings'; taskNavigation: number; tasks: TaskReportMemory;
  selected: InboxItem | null; lookup: ResultLookupState; reading: ResultReadingMemory;
};
export function createTaskReportMemory(): TaskReportMemory { return { scope: '', lookup: { status: 'idle', result: null }, reading: { current: null } }; }
export function createProactiveReportMemory(): ProactiveReportMemory {
  return { lastNavigation: null, tab: 'inbox', taskNavigation: 0, tasks: createTaskReportMemory(), selected: null, lookup: { status: 'idle', result: null }, reading: { current: null } };
}
/** A different saved destination/navigation starts a fresh source lifetime. */
export function restoreTaskReport(memory: TaskReportMemory, scope: string, conversationId: string): ResultLookupState {
  if (memory.scope !== scope || memory.lookup.result && memory.lookup.result.conversationId !== conversationId) {
    memory.lookup = { status: 'idle', result: null }; memory.reading.current = null;
  }
  memory.scope = scope;
  if (memory.lookup.status === 'loading') memory.lookup = { status: 'unavailable', result: null };
  return memory.lookup;
}
export function restoreInboxReport(memory: ProactiveReportMemory): ResultLookupState {
  const { selected, lookup } = memory;
  if (lookup.result && (!selected || selected.target.kind !== 'result' || !matchesResultTarget(lookup.result, { resultId: selected.target.resultId, taskId: selected.taskId, conversationId: selected.conversationId }))) {
    memory.lookup = { status: 'unavailable', result: null }; memory.reading.current = null;
  }
  if (memory.lookup.status === 'loading') memory.lookup = { status: 'unavailable', result: null };
  return memory.lookup;
}
