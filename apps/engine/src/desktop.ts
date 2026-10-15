import { existsSync } from 'node:fs';
import { DesktopRequestSchema, MemoryReplySchema, AutomaticMemoryReplySchema, MAX_MEMORY_REQUEST_BYTES, MAX_MEMORY_REPLY_BYTES } from '@wivyn/contracts';
import type { DesktopReply } from '@wivyn/contracts';
import { MemoryStoreError } from './memory/domain.js';
import { AdmissionError, openAgent } from './agent.js';

// Electron's utility process supplies this port; never start an HTTP adapter here.
const port = (process as unknown as { parentPort: {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(reply: DesktopReply): void;
} }).parentPort;
if (!port) throw new Error('Private desktop parent port required.');
if (existsSync('.env')) process.loadEnvFile('.env');
let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
try { agent = await openAgent(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {}); } catch { /* Fail closed; main still displays unavailable. */ }
let queue = Promise.resolve();
const memoryOperations = new Set<Promise<void>>();
port.on('message', event => {
  let parsed;
  try {
    if (Buffer.byteLength(JSON.stringify(event.data)) > MAX_MEMORY_REQUEST_BYTES) return;
    parsed = DesktopRequestSchema.safeParse(event.data);
  } catch { return; }
  if (!parsed.success) return;
  const request = parsed.data;
  const run = async () => {
    if (request.schemaVersion === 4) {
      let reply;
      try {
        if (!agent) throw new Error();
        const value = request.operation === 'automatic_status' ? await agent.automaticMemory.status() : await agent.automaticMemory.setEnabled(request.input.enabled);
        reply = AutomaticMemoryReplySchema.parse({ schemaVersion: 4, id: request.id, kind: request.operation, value });
      } catch { reply = AutomaticMemoryReplySchema.parse({ schemaVersion: 4, id: request.id, kind: 'error', code: 'memory_unavailable' }); }
      port.postMessage(reply);
      return;
    }
    if (request.schemaVersion === 3) {
      let reply;
      try {
        if (!agent) throw new Error();
        switch (request.operation) {
          case 'memory_list': reply = { ...request, kind: request.operation, value: await agent.memory.list(request.input) }; break;
          case 'memory_get': reply = { ...request, kind: request.operation, value: await agent.memory.get(request.input.id) }; break;
          case 'memory_search': reply = { ...request, kind: request.operation, value: await agent.memory.search(request.input) }; break;
          case 'memory_create': reply = { ...request, kind: request.operation, value: await agent.memory.create(request.input) }; break;
          case 'memory_update': reply = { ...request, kind: request.operation, value: await agent.memory.update(request.input) }; break;
          case 'memory_delete': reply = { ...request, kind: request.operation, value: await agent.memory.remove(request.input) }; break;
        }
        const { schemaVersion, id, kind, value } = reply;
        reply = MemoryReplySchema.parse({ schemaVersion, id, kind, value });
        if (Buffer.byteLength(JSON.stringify(reply)) > MAX_MEMORY_REPLY_BYTES) throw new Error();
      } catch (error) {
        const code = error instanceof MemoryStoreError ? error.code === 'corrupt_store' ? 'memory_unavailable' : error.code : error instanceof AdmissionError && error.code === 'unknown_conversation' ? 'unknown_conversation' : 'memory_unavailable';
        reply = MemoryReplySchema.parse({ schemaVersion: 3, id: request.id, kind: 'error', code });
      }
      port.postMessage(reply);
      return;
    }
    const base = { schemaVersion: 1 as const, id: request.id };
    try {
      if (request.operation === 'close') {
        await Promise.allSettled([...memoryOperations]);
        await agent?.close();
        port.postMessage({ ...base, kind: 'close' });
        process.exit(0);
      }
      if (!agent) throw new Error('unavailable');
      if (request.operation === 'health') port.postMessage({ ...base, kind: 'health', value: { schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: agent.readiness() } });
      if (request.operation === 'snapshot') port.postMessage({ ...base, schemaVersion: request.schemaVersion, kind: 'snapshot', value: await agent.snapshot(request.schemaVersion === 2 ? request.conversationId : undefined) });
      if (request.operation === 'list') port.postMessage({ ...base, schemaVersion: 2, kind: 'list', value: await agent.listConversations() });
      if (request.operation === 'create') port.postMessage({ ...base, schemaVersion: 2, kind: 'create', value: await agent.createConversation(request.conversationId) });
      if (request.operation === 'update') port.postMessage({ ...base, schemaVersion: 2, kind: 'update', value: await agent.updateConversation(request.input) });
      if (request.operation === 'submit') port.postMessage({ ...base, kind: 'submit', value: await agent.submit(request.input) });
    } catch (error) {
      const code = error instanceof AdmissionError ? error.code : 'runtime_unavailable';
      const safe = ['unknown_conversation', 'request_id_conflict', 'agent_not_configured', 'conversation_archived'].includes(code) ? code as 'conversation_archived' | 'unknown_conversation' | 'request_id_conflict' | 'agent_not_configured' : 'runtime_unavailable';
      port.postMessage({ ...base, kind: 'error', code: safe });
    }
  };
  // Memory CRUD never waits for chat admission or model work in the legacy queue.
  if (request.schemaVersion === 3 || request.schemaVersion === 4) {
    const operation = run();
    memoryOperations.add(operation);
    void operation.finally(() => memoryOperations.delete(operation));
  }
  else queue = queue.then(run);
});
process.on('SIGTERM', () => { void queue.then(async () => { await Promise.allSettled([...memoryOperations]); await agent?.close(); process.exit(0); }); });
