import { OccurrenceSchema, type Occurrence, type RunNowCustodyClient, type RunNowInput } from '@wivyn/contracts';
import { create } from 'zustand';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { createRunNow } from './run-now';

/**
 * The receipt of one requested run: the saved reservation is one fact, what the owner last read
 * back from the Engine is another. Kept per routine for this window, so it survives collapsing
 * the row. Recovery can install one too, but never over an existing receipt on its own.
 */
export type RunReceiptState = {
  requestId: string;
  input: RunNowInput;
  acknowledgement: Occurrence;
  /** The occurrence as last read back; null until the owner refreshes. */
  confirmed: Occurrence | null;
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  message: string;
};

type RunNowReceipts = {
  byRoutine: Record<string, RunReceiptState>;
  set: (change: Partial<Omit<RunNowReceipts, 'set'>>) => void;
};

/** UI state only; the Engine keeps the authoritative facts. */
export const useRunNowReceipts = create<RunNowReceipts>()(set => ({ byRoutine: {}, set: change => set(change) }));

/** `auto` never replaces an existing receipt; an explicit view can. Returns whether it installed. */
export function installReceipt(input: RunNowInput, acknowledgement: Occurrence, mode: 'auto' | 'replace'): boolean {
  const { byRoutine, set } = useRunNowReceipts.getState();
  if (mode === 'auto' && byRoutine[input.routineId]) return false;
  set({ byRoutine: { ...byRoutine, [input.routineId]: { requestId: input.requestId, input, acknowledgement, confirmed: null, status: 'idle', message: '' } } });
  return true;
}

const sameReservation = (a: Occurrence, b: Occurrence) =>
  a.occurrenceId === b.occurrenceId && a.routineId === b.routineId && a.revision === b.revision
    && a.kind === b.kind && a.scheduledAt === b.scheduledAt;

/** Read the exact run back. A read changes nothing; it only reports what the Engine saved. */
export async function refreshReceipt(input: RunNowInput, acknowledgement: Occurrence): Promise<void> {
  const state = useRunNowReceipts.getState();
  const receipt = state.byRoutine[input.routineId];
  if (!receipt || receipt.requestId !== input.requestId) return;
  state.set({ byRoutine: { ...state.byRoutine, [input.routineId]: { ...receipt, status: 'loading', message: '' } } });
  try {
    const { proactive } = bridge();
    if (!proactive.occurrence) throw new Error('unsupported');
    const value = await proactive.occurrence({ conversationId: input.conversationId, routineId: input.routineId, occurrenceId: acknowledgement.occurrenceId });
    const occurrence = OccurrenceSchema.parse(value.occurrence);
    if (!sameReservation(occurrence, acknowledgement)) throw new Error('runtime_unavailable');
    const current = useRunNowReceipts.getState().byRoutine[input.routineId];
    if (!current || current.requestId !== input.requestId) return;
    // A task id can appear over time but never change or disappear from a saved occurrence.
    if (current.confirmed?.taskId && occurrence.taskId !== current.confirmed.taskId) throw new Error('runtime_unavailable');
    useRunNowReceipts.getState().set({ byRoutine: { ...useRunNowReceipts.getState().byRoutine, [input.routineId]: { ...current, confirmed: occurrence, status: 'ready', message: '' } } });
  } catch (error) {
    const message = error instanceof Error && error.message === 'unsupported'
      ? '这个客户端不支持查询运行状态。'
      : '暂时读不到这次运行的状态，可以再刷新一次。';
    const current = useRunNowReceipts.getState().byRoutine[input.routineId];
    if (!current || current.requestId !== input.requestId) return;
    useRunNowReceipts.getState().set({ byRoutine: { ...useRunNowReceipts.getState().byRoutine, [input.routineId]: { ...current, status: 'unavailable', message } } });
  }
}

function custody(): RunNowCustodyClient {
  const { proactive } = bridge();
  if (!proactive.runNowRequests) throw new Error('runtime_unavailable');
  return proactive.runNowRequests;
}

/** Retained Run now requests whose reply never came back. Reading them sends nothing. */
export const useRetainedRunNows = () =>
  useBridgeRead(async wivyn => (wivyn.proactive.runNowRequests ? await wivyn.proactive.runNowRequests.summaries() : []), { everyMs: 5_000 });

export const runNowCustody = custody;

/** One window-wide submit: a retry after remount keeps its request id. */
export const submitRunNow = createRunNow(custody);
