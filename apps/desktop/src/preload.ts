import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from '@wivyn/contracts';
// Main validates the owning frame; validate the v3 result again before publishing it.
import { MemoryReplySchema, AutomaticMemoryReplySchema } from '@wivyn/contracts';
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
const bridge: DesktopBridge = {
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
