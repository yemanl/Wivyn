import type { DesktopBridge } from '@wivyn/contracts';

declare global {
  interface Window { wivyn?: DesktopBridge }
}

/** The preload bridge is the renderer's only way to reach the Engine. It validates every reply. */
export function bridge(): DesktopBridge {
  if (!window.wivyn) throw new Error('bridge_unavailable');
  return window.wivyn;
}
