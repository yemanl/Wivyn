import { randomUUID } from 'node:crypto';
import { byteLength, CallSchema, errorCode, WIRE_LIMITS, WorkerMessageSchema } from '@wivyn/accord';
import type { Implementation, Reply, VineEvent, WorkerRequest } from '@wivyn/accord';

type Options = {
  /** Heartwood's port, or undefined while it is not running. */
  worker(): { postMessage(request: WorkerRequest): void } | undefined;
  /** Vines Main implements itself, such as `desktop`. */
  local: readonly Implementation[];
  /** A Heartwood event, forwarded to the window. */
  onEvent(event: VineEvent): void;
  timeoutMs?: number;
  closeTimeoutMs?: number;
};

/**
 * Main's part of the one channel (ADR-0017). It checks only the envelope — argument count, names, bytes — and never a
 * Vine's schema; Heartwood validates each method's input. Every call resolves to a reply, never a thrown message.
 */
export function createChannel({ worker, local, onEvent, timeoutMs = 30_000, closeTimeoutMs = 15_000 }: Options) {
  const waiting = new Map<string, { resolve(reply: Reply): void; timer: NodeJS.Timeout }>();
  const closing = new Map<string, (confirmed: boolean) => void>();
  let closed = false;
  const failure = (id: string, code: string): Reply => ({ id, ok: false, code });

  /** Resolve everything in flight as unavailable: Heartwood exited or broke the protocol. */
  function failAll() {
    for (const [id, entry] of waiting) { clearTimeout(entry.timer); entry.resolve(failure(id, 'runtime_unavailable')); }
    waiting.clear();
    for (const done of closing.values()) done(false);
    closing.clear();
  }

  return {
    /** One renderer call: exactly `(vine, method, input)`. */
    async call(args: readonly unknown[]): Promise<Reply> {
      const id = randomUUID();
      if (args.length !== 3) return failure(id, 'invalid_call');
      const parsed = CallSchema.safeParse({ id, vine: args[0], method: args[1], input: args[2] });
      if (!parsed.success) return failure(id, 'invalid_call');
      if (byteLength(parsed.data.input) > WIRE_LIMITS.callBytes) return failure(id, 'call_too_large');
      const call = parsed.data;
      const own = local.find(vine => vine.name === call.vine);
      if (own) {
        try { return { id, ok: true, value: await own.call(call.method, call.input) ?? null }; }
        catch (error) { return failure(id, errorCode(error)); }
      }
      const port = worker();
      if (closed || !port || waiting.size >= WIRE_LIMITS.inFlight) return failure(id, 'runtime_unavailable');
      return new Promise(resolve => {
        const timer = setTimeout(() => { waiting.delete(id); resolve(failure(id, 'runtime_unavailable')); }, timeoutMs);
        waiting.set(id, { resolve, timer });
        port.postMessage({ kind: 'call', call });
      });
    },

    /** A message from Heartwood. Anything malformed or oversized fails every waiting call closed. */
    receive(data: unknown) {
      let message;
      try {
        if (byteLength(data) > WIRE_LIMITS.replyBytes + 1_024) throw new Error('oversized');
        message = WorkerMessageSchema.parse(data);
      } catch { failAll(); return; }
      if (message.kind === 'event') {
        if (byteLength(message.event) <= WIRE_LIMITS.eventBytes) onEvent(message.event);
        return;
      }
      if (message.kind === 'closed') { closing.get(message.id)?.(true); closing.delete(message.id); return; }
      const entry = waiting.get(message.reply.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      waiting.delete(message.reply.id);
      entry.resolve(message.reply);
    },

    /** Heartwood exited. */
    failAll,

    /** Ask Heartwood to finish running calls and release its data lock. Resolves true once it confirms. */
    close(): Promise<boolean> {
      closed = true;
      const port = worker();
      if (!port) return Promise.resolve(false);
      const id = randomUUID();
      return new Promise(resolve => {
        const timer = setTimeout(() => { closing.delete(id); resolve(false); }, closeTimeoutMs);
        closing.set(id, confirmed => { clearTimeout(timer); resolve(confirmed); });
        port.postMessage({ kind: 'close', id });
      });
    },
  };
}
