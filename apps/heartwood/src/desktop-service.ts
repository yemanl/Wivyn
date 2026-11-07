import { validateComposerReply, MAX_COMPOSER_REQUEST_BYTES } from '@wivyn/accord';
import { ModelProbeReplySchema, SettingsReplySchema } from '@wivyn/accord';
import { conversationPinsRequest } from './conversation-pins-service.js';
import { MAX_PIN_BYTES } from '@wivyn/accord';
import { turnCancelRequest } from './turn-cancel-service.js';
import { MAX_TURN_CANCEL_BYTES } from '@wivyn/accord';
import { askAnswerRequest } from './ask-answer-service.js';
import { MAX_ASK_ANSWER_BYTES } from '@wivyn/accord';
import { ModelProbeError } from './core/model-probe.js';
import { existsSync } from 'node:fs';
import { CapabilityReplySchema, MAX_CAPABILITY_BYTES, DesktopRequestSchema, MAX_BODY_BYTES } from '@wivyn/accord';
import type { DesktopReply } from '@wivyn/accord';
import { AdmissionError, openAgent } from './agent.js';

const REQUEST_BYTES: Record<number, number> = { 19: 16_384, 18: MAX_COMPOSER_REQUEST_BYTES, 17: 16_384, 16: MAX_ASK_ANSWER_BYTES, 15: MAX_TURN_CANCEL_BYTES, 8: MAX_PIN_BYTES, 5: MAX_CAPABILITY_BYTES };

export async function startDesktop(options: Parameters<typeof openAgent>[0] = {}) {
  // Electron's utility process supplies this port; never start an HTTP adapter here.
  const port = (process as unknown as { parentPort: {
    on(event: 'message', listener: (event: { data: unknown }) => void): void;
    postMessage(reply: DesktopReply): void;
  } }).parentPort;
  if (!port) throw new Error('Private desktop parent port required.');
  if (existsSync('.env')) process.loadEnvFile('.env');
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  let queue = Promise.resolve();
  const sideOperations = new Set<Promise<void>>();
  // Attach the request listener before openAgent starts: attaching any listener on Electron's parentPort puts the port
  // into flowing mode, so registering the request handler after await openAgent would drop early health/list calls.
  const startup = (async () => {
    // New conversations name themselves from their first message; the E2E fixture turns this off to keep stable titles.
    try {
      agent = await openAgent({ ...(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {}), autoTitle: process.env.WIVYN_AUTO_TITLE !== '0', ...options });
    } catch { /* Fail closed: every request reports runtime_unavailable. */ }
  })();
  port.on('message', event => {
    let parsed;
    try {
      const version = (event.data as { schemaVersion?: number })?.schemaVersion ?? 0;
      if (Buffer.byteLength(JSON.stringify(event.data)) > (REQUEST_BYTES[version] ?? MAX_BODY_BYTES)) return;
      parsed = DesktopRequestSchema.safeParse(event.data);
    } catch { return; }
    if (!parsed.success) return;
    const request = parsed.data;
    const run = async () => {
      await startup;
      if (request.schemaVersion === 18) {
        try {
          if (!agent) throw new Error();
          const value = request.operation === 'composer_model' ? await agent.composer.model(request.input.conversationId, request.input.modelId, request.input.provider) : await agent.composer.get(request.input.conversationId);
          port.postMessage(validateComposerReply({ schemaVersion: 18, id: request.id, kind: 'composer', value }, request));
        } catch { port.postMessage({ schemaVersion: 18, id: request.id, kind: 'error', code: 'runtime_unavailable' }); }
        return;
      }
      if (request.schemaVersion === 19) {
        try {
          if (!agent) throw new Error();
          const models = await agent.settings.probe(request.input, request.operation);
          port.postMessage(ModelProbeReplySchema.parse({ schemaVersion: 19, id: request.id, kind: request.operation, ...(request.operation === 'model_discover' ? { models } : {}) }));
        } catch (error) { port.postMessage({ schemaVersion: 19, id: request.id, kind: 'error', code: error instanceof ModelProbeError ? error.code : 'runtime_unavailable' }); }
        return;
      }
      if (request.schemaVersion === 17) {
        try {
          if (!agent) throw new Error();
          const value = request.operation === 'settings_model' ? await agent.settings.model(request.input) : request.operation === 'settings_skill' ? await agent.settings.skill(request.input.name) : await agent.settings.get();
          const reply = SettingsReplySchema.parse({ schemaVersion: 17, id: request.id, kind: request.operation === 'settings_skill' ? 'skill' : 'settings', value });
          if (Buffer.byteLength(JSON.stringify(reply)) > 1_000_000) throw new Error();
          port.postMessage(reply);
        } catch { port.postMessage({ schemaVersion: 17, id: request.id, kind: 'error', code: 'runtime_unavailable' }); }
        return;
      }
      if (request.schemaVersion === 16) { port.postMessage(await askAnswerRequest(agent, request)); return; }
      if (request.schemaVersion === 15) { port.postMessage(await turnCancelRequest(agent, request)); return; }
      if (request.schemaVersion === 8) { port.postMessage(await conversationPinsRequest(agent?.pins, request)); return; }
      if (request.schemaVersion === 5) {
        let reply;
        try {
          if (!agent) throw new Error();
          let value;
          switch (request.operation) {
            case 'activity_attach': value = await agent.activity.attach(request.input.conversationId); break;
            case 'activity_poll': value = await agent.activity.poll(request.input.streamId); break;
            case 'activity_detach': value = await agent.activity.detach(request.input.streamId); break;
          }
          reply = CapabilityReplySchema.parse({ schemaVersion: 5, id: request.id, kind: request.operation, value });
          if (Buffer.byteLength(JSON.stringify(reply)) > MAX_CAPABILITY_BYTES) throw new Error();
        } catch { reply = CapabilityReplySchema.parse({ schemaVersion: 5, id: request.id, kind: 'error', code: 'capability_unavailable' }); }
        port.postMessage(reply); return;
      }
      const base = { schemaVersion: 1 as const, id: request.id };
      try {
        if (request.operation === 'close') {
          await Promise.allSettled([...sideOperations]);
          await agent?.close();
          port.postMessage({ ...base, kind: 'close' });
          process.exit(0);
        }
        if (!agent) throw new Error('unavailable');
        if (request.operation === 'health') port.postMessage({ ...base, kind: 'health', value: { schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent: agent.readiness() } });
        if (request.operation === 'snapshot') port.postMessage({ ...base, schemaVersion: 2, kind: 'snapshot', value: await agent.snapshot(request.conversationId, request.page) });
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
    // Probes, pins and cancel never wait behind chat admission or model work in the chat queue.
    // Turn cancel runs here too: abort can wait for idle, and must never stall the chat queue.
    if ([19, 15, 8].includes(request.schemaVersion)) {
      const operation = run();
      sideOperations.add(operation);
      void operation.finally(() => sideOperations.delete(operation));
    }
    else queue = queue.then(run);
  });
  // Ctrl+C or closing a terminal signals the whole process group. Main answers with a graceful close request; dying
  // here first would leave engine.lock behind and block the next start.
  process.on('SIGINT', () => {});
  process.on('SIGHUP', () => {});
  process.on('SIGTERM', () => { void startup.then(() => queue).then(async () => { await Promise.allSettled([...sideOperations]); await agent?.close(); process.exit(0); }); });
  await startup;
}
