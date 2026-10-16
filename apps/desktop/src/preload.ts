import { ExecutionReplySchema } from '@wivyn/contracts';
import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '@wivyn/contracts';
// Main validates the owning frame; validate the v3 result again before publishing it.
import { CapabilityReplySchema, MemoryReplySchema, AutomaticMemoryReplySchema } from '@wivyn/contracts';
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
type CapabilityValues = { [R in Exclude<import('@wivyn/contracts').CapabilityReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function capabilityCall<K extends keyof CapabilityValues>(operation: K, input: object): Promise<CapabilityValues[K]> {
  const reply = CapabilityReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error' || reply.kind !== operation) throw new Error('capability_unavailable');
  return reply.value as CapabilityValues[K];
}
type ExecutionValues = { [R in Exclude<import('@wivyn/contracts').ExecutionReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function executionCall<K extends keyof ExecutionValues>(operation: K, input: object): Promise<ExecutionValues[K]> {
  const reply = ExecutionReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply.value as ExecutionValues[K];
}
const bridge: DesktopBridge = {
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
    actions: conversationId => capabilityCall('actions_list', { conversationId }),
    decide: input => capabilityCall('action_decide', input),
    resume: input => capabilityCall('action_resume', input),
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
  getConversation: id => id === undefined ? ipcRenderer.invoke('wivyn:snapshot') : ipcRenderer.invoke('wivyn:snapshot', id),
  listConversations: () => ipcRenderer.invoke('wivyn:list'),
  selectConversation: id => ipcRenderer.invoke('wivyn:select', id),
  createConversation: id => ipcRenderer.invoke('wivyn:create', id),
  updateConversation: input => ipcRenderer.invoke('wivyn:update', input),
  submitMessage: input => ipcRenderer.invoke('wivyn:submit', input),
};
contextBridge.exposeInMainWorld('wivyn', bridge);
