import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { processes } from '@wivyn/accord';
import { listen } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { appendRead, type Shown } from './processes';
import { processesClient } from './client';

/** The process a tool call asked the Terminal panel to show; `at` tells a second ask for the same one apart. */
export const useFocus = create<{ wanted: { id: string; at: number } | null; focus(id: string): void }>(set => ({
  wanted: null,
  focus: id => set({ wanted: { id, at: Date.now() } }),
}));

/** A conversation's processes, newest first, read again when one starts or ends and every few seconds for their times. */
export function useProcessList(conversationId: string) {
  const [read, reload] = useBridgeRead(() => processesClient.list({ conversationId }), { deps: [conversationId], everyMs: 5000 });
  useEffect(() => listen(processes, 'changed', changed => {
    if (changed.conversationId === conversationId) reload();
  }), [conversationId, reload]);
  return [read, reload] as const;
}

/**
 * One process's output as the panel shows it: its latest at first, then each new part as the process writes it or
 * ends. Null until the first read answers.
 */
export function useProcessOutput(conversationId: string, id: string) {
  const [shown, setShown] = useState<Shown | null>(null);
  useEffect(() => {
    let live = true;
    let next: number | undefined;
    let reading = false;
    let again = false;
    const read = async () => {
      if (reading) { again = true; return; }
      reading = true;
      try {
        do {
          again = false;
          const part = await processesClient.output({ conversationId, id, ...(next === undefined ? {} : { after: next }) });
          if (!live) return;
          const first = next === undefined;
          next = part.next;
          setShown(previous => appendRead(first ? null : previous, part));
        } while (again && live);
      } catch { /* The list says when a process is gone; the next event reads again. */ } finally { reading = false; }
    };
    setShown(null);
    void read();
    const offOutput = listen(processes, 'output', wrote => { if (wrote.conversationId === conversationId && wrote.id === id) void read(); });
    const offChanged = listen(processes, 'changed', changed => { if (changed.conversationId === conversationId) void read(); });
    return () => { live = false; offOutput(); offChanged(); };
  }, [conversationId, id]);
  return shown;
}
