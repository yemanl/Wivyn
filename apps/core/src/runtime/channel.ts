import { byteLength, errorCode, WIRE_LIMITS, WorkerRequestSchema } from '@wivyn/protocol';
import type { Call, Reply, ModuleEvent, WorkerMessage } from '@wivyn/protocol';

/** Electron's utility-process parent port, or a test double. */
export type ParentPort = {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: WorkerMessage): void;
};
export type Dispatch = (call: Call) => Promise<unknown>;

/**
 * The core's end of the one channel (ADR-0017). Calls run concurrently and each Module orders its own work. Every call
 * gets exactly one reply: a value, or a failure code that never carries a message. Close waits for running calls.
 */
export function serveChannel(port: ParentPort, dispatch: Dispatch, close: () => Promise<void>) {
  const running = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;
  let notifyClosed!: () => void;
  const closed = new Promise<void>(resolve => { notifyClosed = resolve; });

  async function answer(call: Call) {
    let reply: Reply;
    try {
      if (closing) throw new Error('closing');
      if (byteLength(call.input) > WIRE_LIMITS.callBytes) reply = { id: call.id, ok: false, code: 'call_too_large' };
      else {
        const value = await dispatch(call);
        reply = { id: call.id, ok: true, value: value ?? null };
        if (byteLength(reply) > WIRE_LIMITS.replyBytes) reply = { id: call.id, ok: false, code: 'reply_too_large' };
      }
    } catch (error) {
      reply = { id: call.id, ok: false, code: closing ? 'runtime_unavailable' : errorCode(error) };
    }
    port.postMessage({ kind: 'reply', reply });
  }

  port.on('message', ({ data }) => {
    const request = WorkerRequestSchema.safeParse(data);
    if (!request.success) return;
    if (request.data.kind === 'close') {
      const { id } = request.data;
      closing ??= (async () => {
        await Promise.allSettled([...running]);
        await close().catch(() => {});
      })();
      void closing.then(() => { port.postMessage({ kind: 'closed', id }); notifyClosed(); });
      return;
    }
    const task = answer(request.data.call);
    running.add(task);
    void task.finally(() => running.delete(task));
  });

  return {
    /** Forward a Module event to every window. An event over the byte limit is dropped; readers re-read on their own. */
    emit(event: ModuleEvent) {
      if (!closing && byteLength(event) <= WIRE_LIMITS.eventBytes) port.postMessage({ kind: 'event', event });
    },
    closed,
  };
}
