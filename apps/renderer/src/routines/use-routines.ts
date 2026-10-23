import type { DesktopBridge, Routine, RoutineProposalView } from '@wivyn/contracts';
import { toast } from 'sonner';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { routineDecision } from '../confirmation/adapters';
import { createRoutineControls, type RoutineControl } from './routine-controls';

const REFRESH_MS = 5_000;

/** Every saved Routine. There are at most 64, so the list reads all pages. */
async function readRoutines(proactive: DesktopBridge['proactive']) {
  const all: Routine[] = [];
  let cursor: string | null = null;
  do {
    const page = await proactive.routinesFiltered({ activeOnly: false, limit: 32, ...(cursor ? { cursor } : {}) });
    all.push(...page.items);
    cursor = page.next;
  } while (cursor !== null);
  return all;
}

/** Pending proposals with their full previews; a proposal is only ever shown from its exact saved view. */
async function readPending(proactive: DesktopBridge['proactive']) {
  const page = await proactive.pendingProposals({ limit: 32 });
  return Promise.all(page.items.map(({ proposalId }) => proactive.proposal({ proposalId })));
}

export const useRoutines = () => useBridgeRead(wivyn => readRoutines(wivyn.proactive), { everyMs: REFRESH_MS });
export const usePendingProposals = () => useBridgeRead(wivyn => readPending(wivyn.proactive), { everyMs: REFRESH_MS });

/** Confirms exactly the previewed proposal. Throws when the reply is lost, so the card can resend the same answer. */
export async function confirmProposal(view: RoutineProposalView) {
  const routine = await bridge().proactive.confirm(routineDecision(view));
  toast.success(`Routine「${routine.title}」已确认，会按计划运行。`);
  return routine;
}

// One window-wide set of controls, so a retry after the view remounts keeps its request id.
const runControl = createRoutineControls(() => bridge().proactive);
const controlFailure: Record<RoutineControl, string> = {
  pause: '没能确认已暂停。再点一次会原样重试。',
  resume: '没能确认已恢复。再点一次会原样重试。',
  end: '没能确认已结束。再点一次会原样重试。',
};

export async function controlRoutine(control: RoutineControl, routine: Routine) {
  try {
    await runControl(control, routine);
    return true;
  } catch (error) {
    toast.error(error instanceof Error && error.message === 'conflict' ? '这个 Routine 刚被修改过，已刷新，请再看一眼。' : controlFailure[control]);
    return false;
  }
}
