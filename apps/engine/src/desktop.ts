import { existsSync } from 'node:fs';
import { DesktopRequestSchema } from '@wivyn/contracts';
import type { DesktopReply } from '@wivyn/contracts';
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
port.on('message', event => {
  const parsed = DesktopRequestSchema.safeParse(event.data);
  if (!parsed.success) return;
  const request = parsed.data;
  queue = queue.then(async () => {
    const base = { schemaVersion: 1 as const, id: request.id };
    try {
      if (request.operation === 'close') {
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
  });
});
process.on('SIGTERM', () => { void queue.then(async () => { await agent?.close(); process.exit(0); }); });
