import { ComposerRequestSchema, validateComposerReply } from '@wivyn/accord';
import { RunNowCustodyRequestSchema, validateRunNowCustodyReply } from '@wivyn/accord';
import { OccurrenceGetRequestSchema, validateOccurrenceGetReply } from '@wivyn/accord';
import { TaskCustodyRequestSchema, TaskCustodyReplySchema, validateTaskConfirmationAdmissionResult } from '@wivyn/accord';
import { RoutineFilteredRequestSchema, validateRoutineFilteredReply } from '@wivyn/accord';
import { InboxFilteredRequestSchema, validateInboxFilteredReply } from '@wivyn/accord';
import { SkillInstructionsRequestSchema, validateSkillInstructionsReply } from '@wivyn/accord';
import { ConversationPinsReplySchema } from '@wivyn/accord';
import { TurnCancelRequestSchema, validateTurnCancelReply } from '@wivyn/accord';
import { AskAnswerRequestSchema, validateAskAnswerReply } from '@wivyn/accord';
import { ConversationIdSchema, ConversationMetadataSchema, OpenLinkRequestSchema, OpenLinkReplySchema } from '@wivyn/accord';
import { DesktopPlatformSchema, ProactiveReplySchema, PROACTIVE_REPLY_KINDS } from '@wivyn/accord';
import { ExecutionReplySchema } from '@wivyn/accord';
import { ModelProbeRequestSchema, validateModelProbeReply, SettingsRequestSchema, validateSettingsReply } from '@wivyn/accord';
import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '@wivyn/accord';
// Main validates the owning frame; validate the v3 result again before publishing it.
import { CapabilityReplySchema, MemoryReplySchema, AutomaticMemoryReplySchema } from '@wivyn/accord';
async function memoryCall(operation: string, input: unknown) {
  const reply = MemoryReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply;
}
async function automaticCall(operation: 'automatic_status' | 'automatic_set', input: object) {
  const reply = AutomaticMemoryReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply.value;
}
type CapabilityValues = { [R in Exclude<import('@wivyn/accord').CapabilityReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function capabilityCall<K extends keyof CapabilityValues>(operation: K, input: object): Promise<CapabilityValues[K]> {
  const reply = CapabilityReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error' || reply.kind !== operation) throw new Error('capability_unavailable');
  return reply.value as CapabilityValues[K];
}
type ExecutionValues = { [R in Exclude<import('@wivyn/accord').ExecutionReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function executionCall<K extends keyof ExecutionValues>(operation: K, input: object): Promise<ExecutionValues[K]> {
  const reply = ExecutionReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply.value as ExecutionValues[K];
}
type ProactiveValues = { [R in Exclude<import('@wivyn/accord').ProactiveReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function proactiveCall<K extends keyof typeof PROACTIVE_REPLY_KINDS>(operation: K, input: object): Promise<ProactiveValues[(typeof PROACTIVE_REPLY_KINDS)[K]]> {
  const reply = ProactiveReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== PROACTIVE_REPLY_KINDS[operation]) throw new Error('runtime_unavailable');
  return reply.value as ProactiveValues[(typeof PROACTIVE_REPLY_KINDS)[K]];
}
async function pinsCall(operation: 'pins_read' | 'pins_set' | 'pins_reorder', input: object) {
  const reply = ConversationPinsReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply.value;
}
async function custodyCall(operation: string, input: unknown): Promise<unknown> {
  const request = TaskCustodyRequestSchema.parse({ schemaVersion: 12, id: globalThis.crypto.randomUUID(), operation, input });
  const reply = TaskCustodyReplySchema.parse(await ipcRenderer.invoke('wivyn:task_confirmation', request));
  if (reply.id !== request.id) throw new Error('runtime_unavailable');
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  if (request.operation === 'reconcile' && reply.kind === 'reconcile' && JSON.stringify(reply.value.input) !== JSON.stringify(request.input)) throw new Error('runtime_unavailable');
  if (request.operation === 'read' && reply.kind === 'read' && (reply.value.conversationId !== request.input.conversationId || reply.value.taskId !== request.input.taskId || reply.value.requestId !== request.input.requestId)) throw new Error('runtime_unavailable');
  return reply.value;
}
async function runNowCall(operation: string, input: unknown): Promise<unknown> {
  const request = RunNowCustodyRequestSchema.parse({ schemaVersion: 14, id: globalThis.crypto.randomUUID(), operation, input });
  const reply = validateRunNowCustodyReply(await ipcRenderer.invoke('wivyn:run_now_request', request), request);
  if (reply.kind === 'error') throw new Error(reply.code); return reply.value;
}
const bridge: DesktopBridge = {
  pins: { read: () => pinsCall('pins_read', {}), set: input => pinsCall('pins_set', input), reorder: input => pinsCall('pins_reorder', input) },
  desktopStatus: async () => DesktopPlatformSchema.parse(await ipcRenderer.invoke('wivyn:desktop_status')),
  proactive: {
    runNowRequests: {
      capture: async (...args) => {
        if (args.length !== 1) throw new Error('invalid_input');
        const value = await runNowCall('capture', args[0]) as import('@wivyn/accord').Occurrence | { admission: string };
        if ('admission' in value) throw new Error('run_now_not_attempted'); return value;
      },
      summaries: async (...args: []) => { if (args.length) throw new Error('invalid_input'); return await runNowCall('summaries', {}) as import('@wivyn/accord').RunNowEntry[]; },
      read: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); return await runNowCall('read', args[0]) as import('@wivyn/accord').RunNowEntry; },
      reconcile: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); return await runNowCall('reconcile', args[0]) as import('@wivyn/accord').RunNowComparison; },
      retry: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); return await runNowCall('retry', args[0]) as import('@wivyn/accord').RunNowComparison; },
      acknowledge: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); await runNowCall('acknowledge', args[0]); },
      release: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); await runNowCall('release', args[0]); },
      legacyAck: async (...args: unknown[]) => { if (args.length !== 1) throw new Error('invalid_input'); await runNowCall('legacy_ack', args[0]); },
    },
    occurrence: async (...args: [import('@wivyn/accord').OccurrenceGetInput]) => {
      if (args.length !== 1) throw new Error('invalid_input');
      const parsed = OccurrenceGetRequestSchema.safeParse({ schemaVersion: 13, id: globalThis.crypto.randomUUID(), operation: 'occurrence_get', input: args[0] });
      if (!parsed.success) throw new Error('invalid_input');
      const request = parsed.data;
      const reply = validateOccurrenceGetReply(await ipcRenderer.invoke('wivyn:occurrence_get', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
    confirmations: {
      summaries: async (...args: []) => { if (args.length) throw new Error('invalid_input'); return await custodyCall('summaries', {}) as Awaited<ReturnType<import('@wivyn/accord').TaskConfirmationClient['summaries']>>; },
      read: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); return await custodyCall('read', args[0]) as import('@wivyn/accord').ReviewedTaskAdmission; },
      reconcile: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); return await custodyCall('reconcile', args[0]) as import('@wivyn/accord').TaskAdmissionComparison; },
      retry: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); await custodyCall('retry', args[0]); },
      acknowledge: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); await custodyCall('acknowledge', args[0]); },
      release: async (...args) => { if (args.length !== 1) throw new Error('invalid_input'); await custodyCall('release', args[0]); },
    },
    routinesFiltered: async (...args: [import('@wivyn/accord').RoutineFilteredInput]) => {
      if (args.length !== 1) throw new Error('invalid_input');
      const parsed = RoutineFilteredRequestSchema.safeParse({ schemaVersion: 11, id: globalThis.crypto.randomUUID(), operation: 'routine_page_filtered', input: args[0] });
      if (!parsed.success) throw new Error('invalid_input');
      const request = parsed.data;
      const reply = validateRoutineFilteredReply(await ipcRenderer.invoke('wivyn:routine_page_filtered', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
    inboxFiltered: async (...args: [import('@wivyn/accord').InboxFilteredInput]) => {
      if (args.length !== 1) throw new Error('invalid_input');
      const parsed = InboxFilteredRequestSchema.safeParse({ schemaVersion: 10, id: globalThis.crypto.randomUUID(), operation: 'inbox_page_filtered', input: args[0] });
      if (!parsed.success) throw new Error('invalid_input');
      const request = parsed.data;
      const reply = validateInboxFilteredReply(await ipcRenderer.invoke('wivyn:inbox_page_filtered', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
    capabilities: () => proactiveCall('routine_capabilities', {}),
    propose: input => proactiveCall('routine_propose', input), proposal: input => proactiveCall('routine_proposal_get', input),
    pendingProposals: input => proactiveCall('routine_proposal_page', input), confirm: input => proactiveCall('routine_confirm', input),
    pause: input => proactiveCall('routine_pause', input), resume: input => proactiveCall('routine_resume', input),
    end: input => proactiveCall('routine_end', input),
    // The v7 reply is returned unchanged and custody is NOT retired here. The
    // Renderer retires it explicitly with this narrow call only after it has retained
    // the exact acknowledgement, so a lost delivery keeps custody.
    runNow: input => proactiveCall('routine_run_now', input),
    // No separate top-level acknowledgement route: the receiver-side retirement of a
    // legacy reply is exposed only as runNowRequests.legacyAck above, so the public
    // proactive surface stays strictly enumerated and single-pathed.
    routine: input => proactiveCall('routine_get', input), routines: input => proactiveCall('routine_page', input), occurrences: input => proactiveCall('occurrence_page', input),
    admit: async (...args) => {
      if (args.length !== 1) throw new Error('invalid_input');
      const input = args[0];
      const result = validateTaskConfirmationAdmissionResult(await custodyCall('confirm', input), input);
      if ('admission' in result) throw new Error('confirmation_not_attempted');
      return result;
    }, tasks: input => proactiveCall('task_page', input), task: input => proactiveCall('task_detail', input),
    archive: input => proactiveCall('task_archive', input), closeAttention: input => proactiveCall('task_close_attention', input),
    result: input => proactiveCall('result_get', input), reference: input => proactiveCall('result_reference', input),
    inbox: input => proactiveCall('inbox_page', input), inboxItem: input => proactiveCall('inbox_get', input), decideInbox: input => proactiveCall('inbox_decide', input),
    resident: () => proactiveCall('resident_get', {}), setResident: input => proactiveCall('resident_set', input),
  },
  execution: {
    attachTask: input => executionCall('task_attach', input),
    setWeb: enabled => executionCall('web_set', { enabled }),
    webStatus: () => executionCall('web_status', {}), revokeWeb: () => executionCall('web_revoke', {}),
    mcp: {
      snapshot: () => executionCall('mcp_snapshot', {}), setServer: input => executionCall('mcp_server', input),
      setTool: input => executionCall('mcp_tool', input), connect: input => executionCall('mcp_connect', input), disconnect: input => executionCall('mcp_disconnect', input),
    },
    tasks: {
      create: input => executionCall('task_create', input), list: conversationId => executionCall('task_list', { conversationId }),
      get: input => executionCall('task_get', input), cancel: input => executionCall('task_cancel', input),
    },
  },
  capabilities: {
    async readSkill(id) {
      if (arguments.length !== 1) throw new Error('invalid_request');
      const parsed = SkillInstructionsRequestSchema.safeParse({ schemaVersion: 9, id: globalThis.crypto.randomUUID(), operation: 'skill_instructions_get', input: { id } });
      if (!parsed.success) throw new Error('invalid_request');
      const request = parsed.data;
      const reply = validateSkillInstructionsReply(await ipcRenderer.invoke('wivyn:skill_instructions_get', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
    skills: () => capabilityCall('skills_list', {}),
    setSkill: (id, enabled) => capabilityCall('skill_set', { id, enabled }),
    attach: conversationId => capabilityCall('activity_attach', { conversationId }),
    poll: streamId => capabilityCall('activity_poll', { streamId }),
    detach: streamId => capabilityCall('activity_detach', { streamId }),
  },
  automaticMemory: {
    status: () => automaticCall('automatic_status', {}),
    setEnabled: enabled => automaticCall('automatic_set', { enabled }),
  },
  memory: {
    list: async (input = {}) => { const reply = await memoryCall('memory_list', input); if (reply.kind !== 'memory_list') throw new Error('runtime_unavailable'); return reply.value; },
    get: async id => { const reply = await memoryCall('memory_get', { id }); if (reply.kind !== 'memory_get') throw new Error('runtime_unavailable'); return reply.value; },
    search: async input => { const reply = await memoryCall('memory_search', input); if (reply.kind !== 'memory_search') throw new Error('runtime_unavailable'); return reply.value; },
    create: async input => { const reply = await memoryCall('memory_create', input); if (reply.kind !== 'memory_create') throw new Error('runtime_unavailable'); return reply.value; },
    update: async input => { const reply = await memoryCall('memory_update', input); if (reply.kind !== 'memory_update') throw new Error('runtime_unavailable'); return reply.value; },
    remove: async input => { const reply = await memoryCall('memory_delete', input); if (reply.kind !== 'memory_delete') throw new Error('runtime_unavailable'); return reply.value; },
  },
  getHealth: () => ipcRenderer.invoke('wivyn:health'),
  getConversation: (id, page = {}) => ipcRenderer.invoke('wivyn:snapshot', id, page),
  listConversations: () => ipcRenderer.invoke('wivyn:list'),
  selectConversation: id => ipcRenderer.invoke('wivyn:select', id),
  createConversation: id => ipcRenderer.invoke('wivyn:create', id),
  updateConversation: input => ipcRenderer.invoke('wivyn:update', input),
  chooseConversationProject: async (...args: [string]) => {
    if (args.length !== 1) throw new Error('invalid_request');
    const id = ConversationIdSchema.parse(args[0]);
    const value: unknown = await ipcRenderer.invoke('wivyn:choose_project', id);
    if (value === null) return null;
    const entry = ConversationMetadataSchema.parse(value);
    if (entry.conversationId !== id) throw new Error('runtime_unavailable');
    return entry;
  },
  submitMessage: input => ipcRenderer.invoke('wivyn:submit', input),
  cancelTurn: async (...args: [import('@wivyn/accord').TurnCancelInput]) => {
    if (args.length !== 1) throw new Error('invalid_input');
    const parsed = TurnCancelRequestSchema.safeParse({ schemaVersion: 15, id: globalThis.crypto.randomUUID(), operation: 'turn_cancel', input: args[0] });
    if (!parsed.success) throw new Error('invalid_input');
    const request = parsed.data;
    const reply = validateTurnCancelReply(await ipcRenderer.invoke('wivyn:turn_cancel', request), request);
    if (reply.kind === 'error') throw new Error(reply.code);
    return reply.value.outcome;
  },
  composer: {
    async get(...args: [string]) {
      if (args.length !== 1) throw new Error('invalid_request');
      const request = ComposerRequestSchema.parse({ schemaVersion: 18, id: globalThis.crypto.randomUUID(), operation: 'composer_get', input: { conversationId: args[0] } });
      const reply = validateComposerReply(await ipcRenderer.invoke('wivyn:composer', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
    async model(...args: [string, string, string?]) {
      if (args.length < 2 || args.length > 3) throw new Error('invalid_request');
      const request = ComposerRequestSchema.parse({ schemaVersion: 18, id: globalThis.crypto.randomUUID(), operation: 'composer_model', input: { conversationId: args[0], modelId: args[1], ...(args[2] ? { provider: args[2] } : {}) } });
      const reply = validateComposerReply(await ipcRenderer.invoke('wivyn:composer', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      return reply.value;
    },
  },
  settings: {
    async discover(input) {
      const request = ModelProbeRequestSchema.parse({ schemaVersion: 19, id: globalThis.crypto.randomUUID(), operation: 'model_discover', input });
      const reply = validateModelProbeReply(await ipcRenderer.invoke('wivyn:model-probe', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      if (reply.kind !== 'model_discover') throw new Error('runtime_unavailable');
      return reply.models;
    },
    async test(input) {
      const request = ModelProbeRequestSchema.parse({ schemaVersion: 19, id: globalThis.crypto.randomUUID(), operation: 'model_test', input });
      const reply = validateModelProbeReply(await ipcRenderer.invoke('wivyn:model-probe', request), request);
      if (reply.kind === 'error') throw new Error(reply.code);
      if (reply.kind !== 'model_test') throw new Error('runtime_unavailable');
    },
    async get(...args: []) {
      if (args.length) throw new Error('invalid_request');
      const request = SettingsRequestSchema.parse({ schemaVersion: 17, id: globalThis.crypto.randomUUID(), operation: 'settings_get' });
      const reply = validateSettingsReply(await ipcRenderer.invoke('wivyn:settings', request), request);
      if (reply.kind !== 'settings') throw new Error('runtime_unavailable');
      return reply.value;
    },
    async model(...args: [import('@wivyn/accord').ModelInput]) {
      if (args.length !== 1) throw new Error('invalid_request');
      const request = SettingsRequestSchema.parse({ schemaVersion: 17, id: globalThis.crypto.randomUUID(), operation: 'settings_model', input: args[0] });
      const reply = validateSettingsReply(await ipcRenderer.invoke('wivyn:settings', request), request);
      if (reply.kind !== 'settings') throw new Error('runtime_unavailable');
      return reply.value;
    },
    async skill(...args: [string]) {
      if (args.length !== 1) throw new Error('invalid_request');
      const request = SettingsRequestSchema.parse({ schemaVersion: 17, id: globalThis.crypto.randomUUID(), operation: 'settings_skill', input: { name: args[0] } });
      const reply = validateSettingsReply(await ipcRenderer.invoke('wivyn:settings', request), request);
      if (reply.kind !== 'skill') throw new Error('runtime_unavailable');
      return reply.value;
    },
  },
  answerAsk: async (...args: [import('@wivyn/accord').AskAnswerInput]) => {
    if (args.length !== 1) throw new Error('invalid_input');
    const parsed = AskAnswerRequestSchema.safeParse({ schemaVersion: 16, id: globalThis.crypto.randomUUID(), operation: 'ask_answer', input: args[0] });
    if (!parsed.success) throw new Error('invalid_input');
    const request = parsed.data;
    const reply = validateAskAnswerReply(await ipcRenderer.invoke('wivyn:ask_answer', request), request);
    if (reply.kind === 'error') throw new Error(reply.code);
    return reply.value;
  },
  openLink: async (...args: [string]) => {
    if (args.length !== 1) throw new Error('invalid_input');
    const request = OpenLinkRequestSchema.safeParse({ target: args[0] });
    if (!request.success) throw new Error('invalid_link');
    const reply = OpenLinkReplySchema.parse(await ipcRenderer.invoke('wivyn:open_link', request.data));
    if (!reply.ok) throw new Error(reply.code);
  },
};
contextBridge.exposeInMainWorld('wivyn', bridge);
