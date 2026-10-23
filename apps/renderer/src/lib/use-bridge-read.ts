import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge } from './bridge';
import type { DesktopBridge } from '@wivyn/contracts';

export type BridgeRead<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'failed'; error: string };

type Options = {
  /** The read's inputs. A change starts over from `loading`. */
  deps?: readonly unknown[];
  /** Read again this long after each reply. The Engine starts after the window, so the first reads can fail. */
  everyMs?: number;
};

/**
 * Reads Engine data through the bridge, optionally polling, and again on reload(). Writes never go
 * through here, but a write that replies with the new state can hand it to replace().
 */
export function useBridgeRead<T>(read: (wivyn: DesktopBridge, signal: AbortSignal) => Promise<T>, { deps = [], everyMs }: Options = {}) {
  const [state, setState] = useState<BridgeRead<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  // Keep the latest closure without restarting the poll on every render.
  const latest = useRef(read);
  latest.current = read;
  // A read that started before replace() may carry older state, so its answer is dropped.
  const generation = useRef(0);
  const replace = useCallback((value: T) => { generation.current += 1; setState({ status: 'ready', value }); }, []);

  useEffect(() => setState({ status: 'loading' }), deps);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      const started = generation.current;
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return latest.current(bridge(), controller.signal);
      }).then(
        value => { if (live && started === generation.current) setState({ status: 'ready', value }); },
        (error: unknown) => { if (live && started === generation.current) setState({ status: 'failed', error: error instanceof Error ? error.message : 'runtime_unavailable' }); },
      ).finally(() => { if (live && everyMs) timer = setTimeout(run, everyMs); });
    };
    run();
    return () => { live = false; controller.abort(); clearTimeout(timer); };
  }, [attempt, everyMs, ...deps]);

  return [state, reload, replace] as const;
}
