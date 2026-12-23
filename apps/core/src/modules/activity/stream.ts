import { randomUUID } from 'node:crypto';
import type { Context } from '@earendil-works/chord/context';
import { ACTIVITY_LIMITS, parseActivityEvent, type ActivityEvent } from '@wivyn/protocol';
import { projectActivity, type ProjectionSource } from './projection.js';

/** Single-consumer bounded mailbox. Overflow drops the suffix and seals it with an explicit resync. */
export class ActivityBuffer {
  #queue: ActivityEvent[] = [];
  #waiter: ((value: ActivityEvent | null) => void) | undefined;
  #closed = false;
  push(event: ActivityEvent, overflow: () => ActivityEvent): boolean {
    if (this.#closed) return false;
    event = parseActivityEvent(event);
    if (this.#waiter) { const resolve = this.#waiter; this.#waiter = undefined; resolve(event); return true; }
    if (this.#queue.length >= ACTIVITY_LIMITS.bufferedEvents) {
      this.#queue = [parseActivityEvent(overflow())];
      this.#closed = true;
      return false;
    }
    this.#queue.push(event);
    return true;
  }
  drain(): ActivityEvent[] { return this.#queue.splice(0); }
  next(): Promise<ActivityEvent | null> {
    if (this.#waiter) return Promise.reject(new Error('Activity already has a reader'));
    const event = this.#queue.shift();
    if (event) return Promise.resolve(event);
    if (this.#closed) return Promise.resolve(null);
    return new Promise(resolve => { this.#waiter = resolve; });
  }
  close() {
    this.#closed = true;
    this.#queue = [];
    this.#waiter?.(null);
    this.#waiter = undefined;
  }
  seal() { this.#closed = true; }
}

/** Attach only after the private Engine resolves and authorizes the public conversation mapping. */
export async function attachActivity(source: ProjectionSource, context: Context) {
  const streamId = randomUUID();
  const snapshotGeneration = randomUUID();
  const buffer = new ActivityBuffer();
  const watch = await source.conversation.watch(context);
  let stopped = false;
  let seq = 0;
  const base = () => ({ schemaVersion: 1 as const, conversationId: source.conversationId, streamId, snapshotGeneration, seq: ++seq });
  const resync = (reason: 'overflow' | 'upstream_replaced' | 'unavailable'): ActivityEvent => ({ ...base(), kind: 'resync_required', reason });
  const stop = () => { stopped = true; void watch.stop(); };
  const send = (event: ActivityEvent) => {
    if (!buffer.push(event, () => resync('overflow'))) stop();
  };
  const fail = (reason: 'upstream_replaced' | 'unavailable') => {
    if (stopped) return;
    send(resync(reason)); buffer.seal(); stop();
  };
  try {
    const projection = await projectActivity(source, watch.value, context);
    send({ ...base(), kind: 'snapshot', seq: 1, projection });
    watch.start(async (call, frameContext) => {
      if (stopped) return;
      if (call.kind === 'failed' || call.retired) { fail('unavailable'); return; }
      // Upstream replacement means observations were lost; no replay is available.
      if (call.ops.some(op => op[0] === 'r')) { fail('upstream_replaced'); return; }
      try {
        const projection = await projectActivity(source, call.value, frameContext);
        if (!stopped) send({ ...base(), kind: 'update', projection });
      } catch { fail('unavailable'); }
    });
    void watch.closed.then(() => fail('unavailable'));
    return { streamId, snapshotGeneration, next: () => buffer.next(), poll: () => buffer.drain(), close: async () => {
      stop(); buffer.close(); await watch.closed;
    } };
  } catch {
    stop(); buffer.close(); await watch.closed;
    throw new Error('Activity unavailable');
  }
}
