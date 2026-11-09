import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { byteLength, CallSchema, errorCode, WIRE_LIMITS } from '@wivyn/protocol';
import type { Call, CoreMessage, ModuleEvent, Reply } from '@wivyn/protocol';

export type Dispatch = (call: Call) => Promise<unknown>;
export type Streams = {
  /** Calls, one JSON object per line: the core's stdin. */
  readonly input: Readable;
  /** Replies and events, one JSON object per line: the core's stdout, which carries nothing else. */
  readonly output: Writable;
  /** Why a line was dropped; the core's stderr. */
  readonly log?: (message: string) => void;
};

/**
 * The core's end of the one channel (ADR-0019). Calls run concurrently and each module orders its own work. Every call
 * gets exactly one reply: a value, or a failure code that never carries a message. The end of the input closes the
 * channel: running calls finish, then `close` runs, then `closed` resolves.
 */
export function serveChannel({ input, output, log = () => {} }: Streams, dispatch: Dispatch, close: () => Promise<void>) {
  const running = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;
  let notifyClosed!: () => void;
  const closed = new Promise<void>(resolve => { notifyClosed = resolve; });
  const send = (message: CoreMessage) => { output.write(JSON.stringify(message) + '\n'); };

  async function answer(call: Call) {
    let reply: Reply;
    try {
      if (closing) throw new Error('closing');
      const value = await dispatch(call);
      reply = { id: call.id, ok: true, value: value ?? null };
      if (byteLength(reply) > WIRE_LIMITS.replyBytes) reply = { id: call.id, ok: false, code: 'reply_too_large' };
    } catch (error) {
      reply = { id: call.id, ok: false, code: closing ? 'runtime_unavailable' : errorCode(error) };
    }
    send(reply);
  }

  /** A line that names a call id gets a refusal; anything else cannot be answered and is only logged. */
  function refuse(line: string, code: 'invalid_call' | 'call_too_large') {
    let id: unknown;
    try { id = (JSON.parse(line) as { id?: unknown })?.id; } catch { /* not JSON */ }
    const parsed = CallSchema.shape.id.safeParse(id);
    if (parsed.success) send({ id: parsed.data, ok: false, code });
    else log(`dropped a line: ${code}`);
  }

  function receive(line: string) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > WIRE_LIMITS.callBytes) return refuse(line, 'call_too_large');
    let call: Call;
    try {
      const parsed = CallSchema.safeParse(JSON.parse(line));
      if (!parsed.success) return refuse(line, 'invalid_call');
      call = parsed.data;
    } catch { return refuse(line, 'invalid_call'); }
    const task = answer(call);
    running.add(task);
    void task.finally(() => running.delete(task));
  }

  /** Refuse new calls, let running ones finish, then close. Safe to call more than once. */
  function shutdown() {
    closing ??= (async () => {
      await Promise.allSettled([...running]);
      await close().catch(() => {});
      notifyClosed();
    })();
    return closing;
  }

  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on('line', receive);
  lines.on('close', () => { void shutdown(); });

  return {
    /** Forward a module event. An event over the byte limit is dropped; the app re-reads on its own. */
    emit(event: ModuleEvent) {
      if (!closing && byteLength(event) <= WIRE_LIMITS.eventBytes) send(event);
    },
    /** Close without waiting for the end of the input, as a signal asks. */
    shutdown,
    closed,
  };
}
