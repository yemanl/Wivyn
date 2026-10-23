import { useCallback, useEffect, useState } from 'react';
import { bridge } from './bridge';
import type { DesktopBridge } from '@wivyn/contracts';

export type BridgeRead<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'failed'; error: string };

/** Reads Engine data once through the bridge, and again on reload(). Writes never go through here. */
export function useBridgeRead<T>(read: (wivyn: DesktopBridge) => Promise<T>, deps: readonly unknown[] = []) {
  const [state, setState] = useState<BridgeRead<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    Promise.resolve().then(() => read(bridge())).then(
      value => { if (live) setState({ status: 'ready', value }); },
      (error: unknown) => { if (live) setState({ status: 'failed', error: error instanceof Error ? error.message : 'runtime_unavailable' }); },
    );
    return () => { live = false; };
    // Callers pass the read's inputs as deps; the read function itself may be a new closure each render.
  }, [attempt, ...deps]);
  return [state, reload] as const;
}
