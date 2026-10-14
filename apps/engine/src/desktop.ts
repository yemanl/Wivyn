import { pathToFileURL } from 'node:url';
import {
  DESKTOP_MAX_FRAME_BYTES, DESKTOP_MAX_PENDING, DesktopErrorCodeSchema,
  DesktopRequestSchema, DesktopResponseSchema,
} from '@wivyn/contracts/desktop';
import type { DesktopRequest, DesktopResponse } from '@wivyn/contracts/desktop';
import { HealthSchema } from '@wivyn/contracts';
import { AdmissionError, openAgent } from './agent.js';

const TIMEOUT_MS = 5_000;

export async function runDesktop() {
  const agent = await openAgent(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {});
  let state: 'awaiting_handshake' | 'connected' | 'closing' = 'awaiting_handshake';
  let buffered = Buffer.alloc(0);
  const queue: DesktopRequest[] = [];
  let processing: Promise<void> | undefined;
  let partialTimer: NodeJS.Timeout | undefined;
  let closing: Promise<boolean> | undefined;
  const close = () => {
    closing ??= (async () => {
      state = 'closing';
      queue.length = 0;
      clearTimeout(partialTimer);
      process.stdin.pause();
      process.stdin.removeListener('data', onData);
      process.stdin.destroy();
      const deadline = setTimeout(() => process.exit(1), TIMEOUT_MS);
      try { await agent.close(); return true; }
      catch { process.stderr.write('Wivyn desktop engine shutdown failed.\n'); process.exitCode = 1; return false; }
      finally { clearTimeout(deadline); }
    })();
    return closing;
  };
  const fail = () => {
    process.stderr.write('Wivyn desktop protocol or lifecycle failure.\n');
    process.exitCode = 1;
    void close();
  };
  const send = async (response: DesktopResponse) => {
    let frame = JSON.stringify(DesktopResponseSchema.parse(response));
    if (Buffer.byteLength(frame) > DESKTOP_MAX_FRAME_BYTES) {
      frame = JSON.stringify(DesktopResponseSchema.parse({ schemaVersion: 1, requestId: response.requestId, type: 'error', payload: { code: 'response_too_large' } }));
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Output timeout')), TIMEOUT_MS);
      process.stdout.write(`${frame}\n`, error => { clearTimeout(timer); error ? reject(error) : resolve(); });
    });
  };
  const handle = async (request: DesktopRequest) => {
    const base = { schemaVersion: 1 as const, requestId: request.requestId };
    if (state === 'awaiting_handshake' && request.type !== 'handshake') throw new Error('Handshake required');
    switch (request.type) {
      case 'handshake':
        if (state !== 'awaiting_handshake') throw new Error('Duplicate handshake');
        state = 'connected';
        await send({ ...base, type: 'handshake', payload: { protocol: 'wivyn-desktop', maxFrameBytes: DESKTOP_MAX_FRAME_BYTES } });
        return;
      case 'health':
        await send({ ...base, type: 'health', payload: HealthSchema.parse({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: agent.readiness() }) });
        return;
      case 'snapshot':
        await send({ ...base, type: 'snapshot', payload: await agent.snapshot() });
        return;
      case 'submit':
        try { await send({ ...base, type: 'submit', payload: await agent.submit({ ...base, ...request.payload }) }); }
        catch (error) {
          const code = DesktopErrorCodeSchema.parse(error instanceof AdmissionError ? error.code : 'internal_error');
          await send({ ...base, type: 'error', payload: { code } });
        }
        return;
      case 'shutdown':
        if (await close()) await send({ ...base, type: 'shutdown', payload: { closed: true } });
        else await send({ ...base, type: 'error', payload: { code: 'internal_error' } });
        return;
    }
  };
  const drain = async () => {
    while (queue.length && state !== 'closing') {
      const request = queue.shift();
      if (!request) return;
      const deadline = setTimeout(fail, TIMEOUT_MS);
      try { await handle(request); } finally { clearTimeout(deadline); }
    }
  };
  function onData(chunk: Buffer) {
    if (state === 'closing') return;
    let offset = 0;
    try {
      while (offset < chunk.length) {
        const newline = chunk.indexOf(10, offset);
        const end = newline === -1 ? chunk.length : newline;
        if (buffered.length + end - offset > DESKTOP_MAX_FRAME_BYTES) throw new Error('Frame limit');
        buffered = Buffer.concat([buffered, chunk.subarray(offset, end)]);
        offset = end + 1;
        if (newline === -1) break;
        if (queue.length >= DESKTOP_MAX_PENDING) throw new Error('Queue limit');
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffered);
        queue.push(DesktopRequestSchema.parse(JSON.parse(decoded)));
        buffered = Buffer.alloc(0);
        clearTimeout(partialTimer);
        partialTimer = undefined;
      }
      if (buffered.length && !partialTimer) partialTimer = setTimeout(fail, TIMEOUT_MS);
      if (!processing) {
        processing = drain().catch(fail).finally(() => { processing = undefined; });
      }
    } catch { fail(); }
  }
  process.stdin.on('data', onData);
  process.stdin.once('end', () => {
    if (buffered.length) { fail(); return; }
    void (processing ?? Promise.resolve()).then(close).catch(fail);
  });
  process.stdin.once('error', fail);
  process.stdout.once('error', fail);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void close().catch(fail); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await runDesktop(); }
  catch { process.stderr.write('Wivyn desktop engine could not start. Check data ownership and configuration.\n'); process.exitCode = 1; }
}
