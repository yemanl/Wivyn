import type { Readable, Writable } from 'node:stream';
import { CallSchema, errorCode, WIRE_LIMITS } from '@wivyn/protocol';
import type { Call, CoreMessage, ModuleEvent } from '@wivyn/protocol';

export type Dispatch = (call: Call) => Promise<unknown>;
export type Streams = {
  /** Calls, one JSON object per line: the core's stdin. */
  readonly input: Readable;
  /** Replies and events, one JSON object per line: the core's stdout, which carries nothing else. */
  readonly output: Writable;
  /** Why a line was dropped; the core's stderr. */
  readonly log?: (message: string) => void;
};

const UUID_RE =
  /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const MODULE_RE = /^[a-z][a-z0-9-]{0,39}$/;
const METHOD_RE = /^[a-z][A-Za-z0-9]{0,63}$/;

function fastParseCall(raw: unknown): Call | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = obj.id;
  const mod = obj.module;
  const method = obj.method;
  if (typeof id !== 'string' || typeof mod !== 'string' || typeof method !== 'string') return null;
  if (id.length !== 36 || !UUID_RE.test(id)) return null;
  if (!MODULE_RE.test(mod) || !METHOD_RE.test(method)) return null;
  for (const k in obj) {
    if (k !== 'id' && k !== 'module' && k !== 'method' && k !== 'input') return null;
  }
  return obj as Call;
}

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

  const canCork = typeof output.cork === 'function' && typeof output.uncork === 'function';
  let corked = false;
  const writeLine = (lineWithNewline: string) => {
    if (canCork && !corked) {
      corked = true;
      output.cork();
      queueMicrotask(() => {
        corked = false;
        output.uncork();
      });
    }
    output.write(lineWithNewline);
  };
  const send = (message: CoreMessage) => { writeLine(JSON.stringify(message) + '\n'); };
  const exceedsBytes = (json: string, limit: number) => json.length * 3 > limit && Buffer.byteLength(json) > limit;

  async function answer(call: Call) {
    try {
      if (closing) throw new Error('closing');
      const value = await dispatch(call);
      const valJson = JSON.stringify(value ?? null);
      // Fast-path envelope construction avoids allocating wrapper object + concatenating twice.
      const line = `{"id":"${call.id}","ok":true,"value":${valJson}}\n`;
      if (line.length - 1 > WIRE_LIMITS.replyBytes / 3 && Buffer.byteLength(line) - 1 > WIRE_LIMITS.replyBytes) {
        send({ id: call.id, ok: false, code: 'reply_too_large' });
      } else {
        writeLine(line);
      }
    } catch (error) {
      send({ id: call.id, ok: false, code: closing ? 'runtime_unavailable' : errorCode(error) });
    }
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
    const len = line.length;
    if (len === 0) return;
    // Fast skip whitespace-only lines without allocating a trimmed string.
    let nonWs = false;
    for (let i = 0; i < len; i++) {
      const c = line.charCodeAt(i);
      if (c > 32) { nonWs = true; break; }
    }
    if (!nonWs) return;
    if (exceedsBytes(line, WIRE_LIMITS.callBytes)) return refuse(line, 'call_too_large');
    let call: Call;
    try {
      const raw: unknown = JSON.parse(line);
      const fast = fastParseCall(raw);
      if (fast !== null) {
        call = fast;
      } else {
        const parsed = CallSchema.safeParse(raw);
        if (!parsed.success) return refuse(line, 'invalid_call');
        call = parsed.data;
      }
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

  // Direct newline framing on Readable stream eliminates node:readline's regex/char-state overhead.
  let remainder = '';
  const onData = (chunk: Buffer | string) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let start = 0;
    let nl = text.indexOf('\n');
    if (nl === -1) {
      remainder += text;
      return;
    }
    if (remainder.length > 0) {
      const end = nl > 0 && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      const first = remainder + text.slice(0, end);
      remainder = '';
      receive(first.endsWith('\r') ? first.slice(0, -1) : first);
      start = nl + 1;
      nl = text.indexOf('\n', start);
    }
    while (nl !== -1) {
      const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
      receive(text.slice(start, end));
      start = nl + 1;
      nl = text.indexOf('\n', start);
    }
    if (start < text.length) remainder = text.slice(start);
  };
  const onEnd = () => {
    if (remainder.length > 0) {
      const line = remainder.endsWith('\r') ? remainder.slice(0, -1) : remainder;
      remainder = '';
      receive(line);
    }
    void shutdown();
  };
  input.on('data', onData);
  input.on('end', onEnd);
  input.on('close', () => { void shutdown(); });

  return {
    /** Forward a module event. An event over the byte limit is dropped; the app re-reads on its own. */
    emit(event: ModuleEvent) {
      if (closing) return;
      const json = JSON.stringify(event);
      if (!exceedsBytes(json, WIRE_LIMITS.eventBytes)) writeLine(json + '\n');
    },
    /** Close without waiting for the end of the input, as a signal asks. */
    shutdown,
    closed,
  };
}
