import { activity, ask, conversations, createClient, desktop, graft, hiraeth, mcp, models, pins, plan, processes, review, rewind, tendril, todo, trellis, type WivynBridge } from '@wivyn/accord';

declare global {
  interface Window { wivyn?: WivynBridge }
}

/** The preload's one channel: the renderer's only way out of the window. */
export function bridge(): WivynBridge {
  if (!window.wivyn) throw new Error('bridge_unavailable');
  return window.wivyn;
}

/** The built-in Vines. Each client checks its input before sending and the reply before returning it. */
export const vines = {
  activity: createClient(activity, bridge),
  ask: createClient(ask, bridge),
  conversations: createClient(conversations, bridge),
  desktop: createClient(desktop, bridge),
  graft: createClient(graft, bridge),
  hiraeth: createClient(hiraeth, bridge),
  mcp: createClient(mcp, bridge),
  models: createClient(models, bridge),
  pins: createClient(pins, bridge),
  plan: createClient(plan, bridge),
  processes: createClient(processes, bridge),
  review: createClient(review, bridge),
  rewind: createClient(rewind, bridge),
  tendril: createClient(tendril, bridge),
  todo: createClient(todo, bridge),
  trellis: createClient(trellis, bridge),
};
export type Vines = typeof vines;
