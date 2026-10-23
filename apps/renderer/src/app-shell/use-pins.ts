import { useEffect, useState } from 'react';
import { bridge } from '@/lib/bridge';
import { PinsController, type PinsState } from './pins-controller';

/** The pins controller for this window, read once on mount and again after every write. */
export function usePins() {
  const [controller] = useState(() => new PinsController(bridge().pins, state => setState(state)));
  const [state, setState] = useState<PinsState>(controller.state);
  useEffect(() => { void controller.read(); }, [controller]);
  return { state, controller };
}
