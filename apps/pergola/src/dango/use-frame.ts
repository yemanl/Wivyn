import { useSyncExternalStore } from 'react';

/** One clock for every animated glyph in the window: a single timer, running only while something listens. */
const TICK_MS = 110;
let frame = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => { frame++; for (const notify of listeners) notify(); }, TICK_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { clearInterval(timer); timer = undefined; }
  };
}

const still = () => () => {};
const zero = () => 0;
const current = () => frame;

/** The shared frame number while `playing`, else 0. Reduced motion keeps every glyph on its still frame. */
export function useFrame(playing: boolean) {
  const moving = playing && !reduced();
  return useSyncExternalStore(moving ? subscribe : still, moving ? current : zero, zero);
}
