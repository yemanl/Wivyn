import { useEffect, useState } from 'react';
import { vines } from '@/lib/bridge';
import { PinsController, type PinsState } from './pins-controller';

const READ_EVERY_MS = 2000;

/**
 * The pins controller for this window. It re-reads on the conversation list's cadence: the Engine
 * starts after the window, so a single read on mount could leave pins unavailable for the session.
 */
export function usePins() {
  const [controller] = useState(() => new PinsController({ read: () => vines.pins.read({}), set: vines.pins.set, reorder: vines.pins.reorder }, state => setState(state)));
  const [state, setState] = useState<PinsState>(controller.state);
  useEffect(() => {
    void controller.read();
    const timer = setInterval(() => void controller.read(), READ_EVERY_MS);
    return () => clearInterval(timer);
  }, [controller]);
  return { state, controller };
}
