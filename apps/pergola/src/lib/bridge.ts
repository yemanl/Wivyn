import { activity, conversations, createClient, desktop, models, pins, readEvent, type Client, type Contract, type EventPayload, type WivynBridge } from '@wivyn/accord';

declare global {
  interface Window { wivyn?: WivynBridge }
}

/** The preload's one channel: the renderer's only way out of the window. */
export function bridge(): WivynBridge {
  if (!window.wivyn) throw new Error('bridge_unavailable');
  return window.wivyn;
}

/**
 * Typed calls to one Vine over the channel: each checks its input before sending and the reply before returning it.
 * A Vine's parts make their own, in the `client.ts` of their folder, so a new Vine never adds a line here.
 */
export const vineClient = <C extends Contract>(contract: C): Client<C> => createClient(contract, bridge);

/** Calls `listener` with each `name` event of the contract's Vine that matches its schema; returns the unsubscribe. */
export function listen<C extends Contract, K extends keyof C['events'] & string>(contract: C, name: K, listener: (payload: EventPayload<C, K>) => void): () => void {
  return bridge().on(event => {
    const payload = readEvent(contract, name, event);
    if (payload !== undefined) listener(payload);
  });
}

/** The Vines the shell itself talks to: the conversation list, tabs, transcript and composer are built on them. */
export const vines = {
  activity: vineClient(activity),
  conversations: vineClient(conversations),
  desktop: vineClient(desktop),
  models: vineClient(models),
  pins: vineClient(pins),
};
export type Vines = typeof vines;
