import { useState } from 'react';

/** Lines a body shows before the rest has to be asked for; about one screen of the transcript. */
export const CLAMP_LINES = 24;

/**
 * Long output shows `CLAMP_LINES` lines and opens the rest in place. A terminal keeps its tail, where live output
 * and the final lines land; everything else keeps its head.
 */
export function useClamp<T>(lines: readonly T[], keep: 'head' | 'tail' = 'head') {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, lines.length - CLAMP_LINES);
  const shown = hidden === 0 ? lines : keep === 'head' ? lines.slice(0, CLAMP_LINES) : lines.slice(hidden);
  return { shown, hidden, expand: () => setAll(true) };
}

export function ShowAll({ hidden, onClick, before = false }: { hidden: number; onClick: () => void; before?: boolean }) {
  if (hidden === 0) return null;
  return (
    <button type="button" onClick={onClick}
      className="w-full px-3 py-1 text-left text-xs text-subtle-foreground outline-none hover:bg-accent hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
      {before ? `显示前面 ${hidden} 行` : `显示其余 ${hidden} 行`}
    </button>
  );
}
