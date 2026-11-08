import { useEffect } from 'react';
import { create } from 'zustand';
import { readEvent, trellis, type VineStatus } from '@wivyn/accord';
import { bridge, vines } from '@/lib/bridge';

type VineList = {
  /** Every Vine Trellis knows; undefined until the first read answers. */
  readonly list: readonly VineStatus[] | undefined;
  /** The last read failed; the list before it stays. */
  readonly failed: boolean;
};

const useStore = create<VineList>(() => ({ list: undefined, failed: false }));

/** Read the list again from Trellis. */
export async function reloadVines(): Promise<void> {
  try { useStore.setState({ list: await vines.trellis.vines({}), failed: false }); } catch { useStore.setState({ failed: true }); }
}

let watching = false;

/** The Vines Trellis knows, shared by every part of the window: read on first use and whenever Trellis says they changed. */
export function useVineList(): VineList {
  useEffect(() => {
    if (watching) return;
    watching = true;
    bridge().on(event => { if (readEvent(trellis, 'changed', event)) void reloadVines(); });
    void reloadVines();
  }, []);
  return useStore();
}
