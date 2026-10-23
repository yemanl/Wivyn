import { useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { createWriteLane, type WriteOutcome } from './write-lane';

const REFRESH_MS = 5_000;

export const useSkills = () => useBridgeRead(wivyn => wivyn.capabilities.skills(), { everyMs: REFRESH_MS * 2 });
export const useMcp = () => useBridgeRead(wivyn => wivyn.execution.mcp.snapshot(), { everyMs: REFRESH_MS });
export const useWeb = () => useBridgeRead(wivyn => wivyn.execution.webStatus(), { everyMs: REFRESH_MS * 2 });
/** The saved choice and what the system actually did with it are read together. */
export const useBackground = () => useBridgeRead(async wivyn => {
  const [settings, platform] = await Promise.all([wivyn.proactive.resident(), wivyn.desktopStatus()]);
  return { settings, platform };
}, { everyMs: REFRESH_MS });

/** A write lane bound to a section's re-read; `busy` follows it. */
export function useLane(reread: () => void, refusals: ReadonlySet<string> = new Set()) {
  const latest = useRef(reread);
  latest.current = reread;
  const [lane] = useState(() => createWriteLane(() => latest.current(), refusals));
  const busy = useSyncExternalStore(lane.subscribe, lane.busy);
  return [lane, busy] as const;
}

/** Says what happened when a write did not simply land. */
export function report(outcome: WriteOutcome<unknown>, refused: (code: string) => string | undefined = () => undefined) {
  if (outcome.status === 'lost') toast.error('没能确认结果，已重新读取，以现在显示的为准。');
  if (outcome.status === 'refused') toast.error(refused(outcome.code) ?? 'Heartwood 没有接受这次修改，已重新读取。');
}
