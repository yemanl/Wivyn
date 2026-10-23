/** How a settings write ended. Only `saved` carries the Engine's new state. */
export type WriteOutcome<T> =
  | { status: 'saved'; value: T }
  | { status: 'refused'; code: string }
  | { status: 'lost' }
  | { status: 'busy' };

const codeOf = (error: unknown) => (error instanceof Error ? error.message : '');

/**
 * One settings section's writes, one at a time. A change is sent exactly once: some of them are not
 * safe to repeat blind (an MCP connect starts a process), so a lost reply is never resent. After
 * anything but `saved` the lane re-reads, and the owner decides again from what the Engine shows.
 */
export function createWriteLane(reread: () => void, refusals: ReadonlySet<string>) {
  let busy = false;
  const listeners = new Set<() => void>();
  const setBusy = (value: boolean) => { busy = value; listeners.forEach(fn => fn()); };

  const run = async <T>(send: () => Promise<T>): Promise<WriteOutcome<T>> => {
    if (busy) return { status: 'busy' };
    setBusy(true);
    try {
      return { status: 'saved', value: await send() };
    } catch (error) {
      const code = codeOf(error);
      reread();
      return refusals.has(code) ? { status: 'refused', code } : { status: 'lost' };
    } finally {
      setBusy(false);
    }
  };

  return {
    run,
    busy: () => busy,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}

export type WriteLane = ReturnType<typeof createWriteLane>;
