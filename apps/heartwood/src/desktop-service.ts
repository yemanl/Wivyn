import { validateComposerReply, MAX_COMPOSER_REQUEST_BYTES } from '@wivyn/accord';
import { ModelProbeReplySchema, SettingsReplySchema } from '@wivyn/accord';
import { createRunNowArrivalOrder } from './run-now-order.js';
import { runNowCompareRequest } from './run-now-compare-service.js';
import { MAX_RUN_NOW_COMPARE_BYTES } from '@wivyn/accord';
import { occurrenceGetRequest } from './occurrence-get-service.js';
import { MAX_OCCURRENCE_BYTES } from '@wivyn/accord';
import { taskAdmissionCompareRequest } from './task-confirmation-service.js';
import { routineFilteredRequest } from './routine-filter-service.js';
import { MAX_ROUTINE_FILTER_REQUEST_BYTES } from '@wivyn/accord';
import { inboxFilteredRequest } from './inbox-filter-service.js';
import { MAX_INBOX_FILTER_REQUEST_BYTES } from '@wivyn/accord';
import { skillInstructionsRequest } from './skill-inspection-service.js';
import { MAX_SKILL_REQUEST_BYTES } from '@wivyn/accord';
import { conversationPinsRequest } from './conversation-pins-service.js';
import { MAX_PIN_BYTES } from '@wivyn/accord';
import { turnCancelRequest } from './turn-cancel-service.js';
import { MAX_TURN_CANCEL_BYTES } from '@wivyn/accord';
import { askAnswerRequest } from './ask-answer-service.js';
import { MAX_ASK_ANSWER_BYTES } from '@wivyn/accord';
import { ModelProbeError } from './core/model-probe.js';
import { randomUUID } from 'node:crypto';
import { DesktopHostRequestSchema, DesktopHostReplySchema, DesktopLifecycleSchema } from '@wivyn/accord';
import { ProactiveReplySchema, MAX_PROACTIVE_REQUEST_BYTES, MAX_PROACTIVE_REPLY_BYTES } from '@wivyn/accord';
import { proactiveRequest } from './proactive.js';
import { ExecutionConfigurationError } from './execution-config.js';
import { ExecutionReplySchema, MAX_EXECUTION_REQUEST_BYTES, MAX_EXECUTION_REPLY_BYTES } from '@wivyn/accord';
import { McpError } from './mcp/index.js';
import { BackgroundTaskError, TaskLifecycleError } from './tasks/index.js';
import { existsSync } from 'node:fs';
import { CapabilityReplySchema, MAX_CAPABILITY_BYTES, DesktopRequestSchema, MemoryReplySchema, AutomaticMemoryReplySchema, MAX_MEMORY_REQUEST_BYTES, MAX_MEMORY_REPLY_BYTES } from '@wivyn/accord';
import type { DesktopReply } from '@wivyn/accord';
import { MemoryStoreError } from './hiraeth/domain.js';
import { AdmissionError, openAgent } from './agent.js';

export async function startDesktop(options: Parameters<typeof openAgent>[0] = {}) {
  // Electron's utility process supplies this port; never start an HTTP adapter here.
  const port = (process as unknown as { parentPort: {
    on(event: 'message', listener: (event: { data: unknown }) => void): void;
    postMessage(reply: DesktopReply): void;
  } }).parentPort;
  if (!port) throw new Error('Private desktop parent port required.');
  if (existsSync('.env')) process.loadEnvFile('.env');
  const hostReplies = new Map<string, { resolve(ok: boolean): void; timer: ReturnType<typeof setTimeout> }>();
  async function hostCall(kind: 'settings' | 'notify', input: object): Promise<boolean> {
    if (hostReplies.size >= 32) return false;
    const id = randomUUID();
    const request = DesktopHostRequestSchema.parse({ channel: 'desktop-host', id, kind, input });
    return new Promise(resolve => {
      const timer = setTimeout(() => { hostReplies.delete(id); resolve(false); }, 5000);
      hostReplies.set(id, { resolve, timer });
      (port.postMessage as (reply: unknown) => void)(request);
    });
  }
  let configurationFailure = false;
  let suspended = false;
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  let queue = Promise.resolve();
  const orderRunNow = createRunNowArrivalOrder();
  let confirmationQueue = Promise.resolve();
  const memoryOperations = new Set<Promise<void>>();
  // Attach the request listener before openAgent starts: attaching any listener on Electron's parentPort puts the port
  // into flowing mode, so registering the request handler after await openAgent would drop early health/list calls.
  const startup = (async () => {
    // New conversations name themselves from their first message; the E2E fixture turns this off to keep stable titles.
    try {
      agent = await openAgent({ ...(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {}), autoTitle: process.env.WIVYN_AUTO_TITLE !== '0', ...options, desktop: {
        notifications: { async notify(input) { return await hostCall('notify', input) ? 'sent' : 'unavailable'; } },
        resident: { async apply(input) { if (!await hostCall('settings', input)) throw new Error('runtime_unavailable'); }, async quit() {} },
      } });
      if (suspended) agent.proactive.seal();
    } catch (error) { configurationFailure = error instanceof ExecutionConfigurationError; /* Fail closed. */ }
  })();
  port.on('message', event => {
    const parsedHost = DesktopHostReplySchema.safeParse(event.data);
    if (parsedHost.success) {
      const waiting = hostReplies.get(parsedHost.data.id);
      if (waiting) { clearTimeout(waiting.timer); hostReplies.delete(parsedHost.data.id); waiting.resolve(parsedHost.data.ok); }
      return;
    }
    const lifecycle = DesktopLifecycleSchema.safeParse(event.data);
    if (lifecycle.success) {
      suspended = lifecycle.data.suspended;
      if (agent) { if (suspended) agent.proactive.seal(); else void agent.proactive.resume().catch(() => {}); }
      return;
    }
    let parsed;
    try {
      if (Buffer.byteLength(JSON.stringify(event.data)) > ((event.data as { schemaVersion?: number })?.schemaVersion === 19 ? 16_384 : (event.data as { schemaVersion?: number })?.schemaVersion === 18 ? MAX_COMPOSER_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 17 ? 16_384 : (event.data as { schemaVersion?: number })?.schemaVersion === 16 ? MAX_ASK_ANSWER_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 15 ? MAX_TURN_CANCEL_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 14 ? MAX_RUN_NOW_COMPARE_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 13 ? MAX_OCCURRENCE_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 12 ? MAX_PROACTIVE_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 11 ? MAX_ROUTINE_FILTER_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 10 ? MAX_INBOX_FILTER_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 9 ? MAX_SKILL_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 8 ? MAX_PIN_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 7 ? MAX_PROACTIVE_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 6 ? MAX_EXECUTION_REQUEST_BYTES : (event.data as { schemaVersion?: number })?.schemaVersion === 5 ? MAX_CAPABILITY_BYTES : MAX_MEMORY_REQUEST_BYTES)) return;
      parsed = DesktopRequestSchema.safeParse(event.data);
    } catch { return; }
    if (!parsed.success) return;
    const request = parsed.data;
    if (request.operation === 'close') { suspended = true; agent?.proactive.seal(); }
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
      if (request.schemaVersion === 14) { port.postMessage(await runNowCompareRequest(agent, request)); return; }
      if (request.schemaVersion === 13) { port.postMessage(await occurrenceGetRequest(agent, request)); return; }
      if (request.schemaVersion === 12) { port.postMessage(await taskAdmissionCompareRequest(agent, request)); return; }
      if (request.schemaVersion === 11) { port.postMessage(await routineFilteredRequest(agent, request)); return; }
      if (request.schemaVersion === 10) { port.postMessage(await inboxFilteredRequest(agent, request)); return; }
      if (request.schemaVersion === 9) { port.postMessage(await skillInstructionsRequest(agent?.capabilities, request)); return; }
      if (request.schemaVersion === 8) { port.postMessage(await conversationPinsRequest(agent?.pins, request)); return; }
      if (request.schemaVersion === 7) {
        let reply = agent ? await proactiveRequest(agent, request) : ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: 'error', code: 'runtime_unavailable' });
        if (Buffer.byteLength(JSON.stringify(reply)) > MAX_PROACTIVE_REPLY_BYTES) reply = ProactiveReplySchema.parse({ schemaVersion: 7, id: request.id, kind: 'error', code: 'runtime_unavailable' });
        port.postMessage(reply); return;
      }
      if (request.schemaVersion === 6) {
        let reply;
        try {
          if (!agent) { if (configurationFailure) throw new ExecutionConfigurationError(); throw new Error(); }
          let value;
          switch (request.operation) {
            case 'web_status': value = agent.execution.webStatus(); break;
            case 'web_set': value = await agent.execution.setWeb(request.input.enabled); break;
            case 'web_revoke': value = await agent.execution.revokeWeb(); break;
            case 'mcp_snapshot': value = await agent.execution.mcp.snapshot(); break;
            case 'mcp_server': value = await agent.execution.mcp.setServer(request.input); break;
            case 'mcp_tool': value = await agent.execution.mcp.setTool(request.input); break;
            case 'mcp_connect': value = await agent.execution.mcp.connect(request.input); break;
            case 'mcp_disconnect': value = await agent.execution.mcp.disconnect(request.input); break;
            case 'task_create': value = await agent.execution.tasks.create(request.input); break;
            case 'task_list': value = await agent.execution.tasks.list(request.input.conversationId); break;
            case 'task_get': value = await agent.execution.tasks.get(request.input); break;
            case 'task_attach': value = await agent.execution.attachTask(request.input); break;
            case 'task_cancel': value = await agent.execution.tasks.cancel(request.input); break;
          }
          reply = ExecutionReplySchema.parse({ schemaVersion: 6, id: request.id, kind: request.operation, value });
          if (Buffer.byteLength(JSON.stringify(reply)) > (request.operation.startsWith('mcp_') ? 48_000 : MAX_EXECUTION_REPLY_BYTES)) throw new Error();
        } catch (e) { reply = ExecutionReplySchema.parse({ schemaVersion: 6, id: request.id, kind: 'error', code: e instanceof McpError || e instanceof BackgroundTaskError || e instanceof TaskLifecycleError && ['invalid_input', 'not_found', 'conflict', 'capacity', 'policy_denied', 'runtime_unavailable', 'corrupt_registry'].includes(e.code) || e instanceof ExecutionConfigurationError ? e.code : 'runtime_unavailable' }); }
        port.postMessage(reply); return;
      }
      if (request.schemaVersion === 5) {
        let reply;
        try {
          if (!agent) throw new Error();
          let value;
          switch (request.operation) {
            case 'skills_list': value = await agent.capabilities.skills(); break;
            case 'skill_set': value = await agent.capabilities.setSkill(request.input.id, request.input.enabled); break;
            case 'activity_attach': value = await agent.capabilities.attach(request.input.conversationId); break;
            case 'activity_poll': value = await agent.capabilities.poll(request.input.streamId); break;
            case 'activity_detach': value = await agent.capabilities.detach(request.input.streamId); break;
          }
          reply = CapabilityReplySchema.parse({ schemaVersion: 5, id: request.id, kind: request.operation, value });
          if (Buffer.byteLength(JSON.stringify(reply)) > MAX_CAPABILITY_BYTES) throw new Error();
        } catch { reply = CapabilityReplySchema.parse({ schemaVersion: 5, id: request.id, kind: 'error', code: 'capability_unavailable' }); }
        port.postMessage(reply); return;
      }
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
          agent?.proactive.seal();
          await Promise.allSettled([...memoryOperations]);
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
    // Register at receipt, before run() can await authorization or native reads.
    if (request.schemaVersion === 14 || request.schemaVersion === 7 && request.operation === 'routine_run_now') {
      const key = request.input.routineId;
      const operation = orderRunNow(key, run);
      const tail = operation.catch(() => {});
      memoryOperations.add(operation);
      void tail.then(() => { memoryOperations.delete(operation); }); return;
    }
    if (request.schemaVersion === 12 || request.schemaVersion === 7 && request.operation === 'task_admit') {
      const operation = confirmationQueue.then(run); confirmationQueue = operation.catch(() => {});
      memoryOperations.add(operation); void operation.finally(() => memoryOperations.delete(operation)); return;
    }
    // Memory CRUD never waits for chat admission or model work in the legacy queue.
    // Turn cancel runs here too: abort can wait for idle, and must never stall the legacy chat queue.
    if (request.schemaVersion === 19 || request.schemaVersion === 15 || request.schemaVersion === 13 || request.schemaVersion === 11 || request.schemaVersion === 10 || request.schemaVersion === 9 || request.schemaVersion === 8 || request.schemaVersion === 7 || request.schemaVersion === 6 || request.schemaVersion === 3 || request.schemaVersion === 4 || request.schemaVersion === 5 && !request.operation.startsWith('activity_')) {
      const operation = run();
      memoryOperations.add(operation);
      void operation.finally(() => memoryOperations.delete(operation));
    }
    else queue = queue.then(run);
  });
  // Ctrl+C or closing a terminal signals the whole process group. Main answers with a graceful close request; dying
  // here first would leave engine.lock behind and block the next start.
  process.on('SIGINT', () => {});
  process.on('SIGHUP', () => {});
  process.on('SIGTERM', () => { void startup.then(() => queue).then(async () => { await Promise.allSettled([...memoryOperations]); await agent?.close(); process.exit(0); }); });
  await startup;
}
