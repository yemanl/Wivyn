import { ComposerRequestSchema, validateComposerReply } from '@wivyn/accord';
import { ConversationPinsReplySchema } from '@wivyn/accord';
import { TurnCancelRequestSchema, validateTurnCancelReply } from '@wivyn/accord';
import { AskAnswerRequestSchema, validateAskAnswerReply } from '@wivyn/accord';
import { ConversationIdSchema, ConversationMetadataSchema, OpenLinkRequestSchema, OpenLinkReplySchema } from '@wivyn/accord';
import { ModelProbeRequestSchema, validateModelProbeReply, SettingsRequestSchema, validateSettingsReply } from '@wivyn/accord';
import { CapabilityReplySchema } from '@wivyn/accord';
import type { DesktopBridge } from '@wivyn/accord';
import { contextBridge, ipcRenderer } from 'electron';

// Main validates the owning frame; replies are validated again here before the renderer sees them.
type CapabilityValues = { [R in Exclude<import('@wivyn/accord').CapabilityReply, { kind: 'error' }> as R['kind']]: R['value'] };
async function capabilityCall<K extends keyof CapabilityValues>(operation: K, input: object): Promise<CapabilityValues[K]> {
  const reply = CapabilityReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error' || reply.kind !== operation) throw new Error('capability_unavailable');
  return reply.value as CapabilityValues[K];
}
async function pinsCall(operation: 'pins_read' | 'pins_set' | 'pins_reorder', input: object) {
  const reply = ConversationPinsReplySchema.parse(await ipcRenderer.invoke(`wivyn:${operation}`, input));
  if (reply.kind === 'error') throw new Error(reply.code);
  if (reply.kind !== operation) throw new Error('runtime_unavailable');
  return reply.value;
}
const bridge: DesktopBridge = {
  pins: { read: () => pinsCall('pins_read', {}), set: input => pinsCall('pins_set', input), reorder: input => pinsCall('pins_reorder', input) },
  capabilities: {
    attach: conversationId => capabilityCall('activity_attach', { conversationId }),
    poll: streamId => capabilityCall('activity_poll', { streamId }),
    detach: streamId => capabilityCall('activity_detach', { streamId }),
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
