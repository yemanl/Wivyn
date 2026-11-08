/// <reference types="vite/client" />
// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
// It answers the shell's own Vines here; every other Vine answers from its own `vines/<name>.ts`, found by name.
import {
  AgentReadinessSchema, ConversationListSchema, ConversationMetadataSchema, ConversationPinsSchema, implement, VineError,
  activity, conversations as conversationsContract, desktop, models, pins as pinsContract,
  type ConversationPins, type Implementation, type WivynBridge,
} from '@wivyn/accord';
import { toast } from 'sonner';
import { conversations, listen, params, selection, transcript } from './state';

const agent = AgentReadinessSchema.parse(params.get('agent') ?? 'ready');
const engineDown = params.get('engine') === 'down';
/** ?images=blind: the preview model does not see images. */
const seesImages = params.get('images') !== 'blind';

let pins: ConversationPins = ConversationPinsSchema.parse({ revision: 1, conversationIds: conversations.slice(1, 2).map(item => item.conversationId) });
// ?pins=lose drops the reply of the next pin write after applying it, to exercise the retry path.
let loseNextPinReply = params.get('pins') === 'lose';
const pinReply = () => {
  if (loseNextPinReply) { loseNextPinReply = false; return Promise.reject(new VineError('runtime_unavailable')); }
  return Promise.resolve(pins);
};

/** The stand-ins of the Vines with a window part: `vines/<name>.ts` default-exports `implement(contract, handlers)`. */
const own = Object.values(import.meta.glob<{ default: Implementation }>('./vines/*.ts', { eager: true })).map(module => module.default);

const vines: Implementation[] = [
  implement(models, {
    async readiness() {
      if (engineDown) throw new VineError('runtime_unavailable');
      return agent;
    },
    async settings() { return { modelSource: 'none' as const, model: null }; },
    async save(input) { return { modelSource: 'file' as const, model: { providers: input.providers.map(({ apiKey: _, ...p }) => ({ ...p, configured: true })), defaultModel: input.defaultModel, compaction: input.compaction, configured: true } }; },
    async discover() { return []; },
    async test() { return null; },
    async composer({ conversationId }) { return { conversationId, models: [{ id: 'preview', label: 'preview', provider: 'preview' }], current: 'preview', currentProvider: 'preview', context: null, images: seesImages }; },
    async choose({ conversationId, modelId }) { return { conversationId, models: [{ id: modelId, label: modelId, provider: 'preview' }], current: modelId, currentProvider: 'preview', context: null, images: seesImages }; },
  }),
  // The browser preview has no Main; a link names what would open.
  implement(desktop, {
    async chooseDirectory() { return '/Users/preview/project'; },
    async openLink({ target }) { toast.message(`将打开：${target}`); return null; },
  }),
  implement(activity, transcript.activity),
  implement(conversationsContract, {
    ...transcript.transcript,
    list: async () => ConversationListSchema.parse({ conversations: [...conversations], selectedConversationId: selection.current }),
    select: async ({ conversationId }) => { selection.current = conversationId; return null; },
    update: async input => {
      const index = conversations.findIndex(item => item.conversationId === input.conversationId);
      if (index < 0) throw new VineError('unknown_conversation');
      const entry = ConversationMetadataSchema.parse({ ...conversations[index]!, ...(input.action === 'archive' ? { archived: input.archived } : input.action === 'rename' ? { title: input.title } : { project: input.cwd ? { cwd: input.cwd, branch: null } : null }) });
      conversations[index] = entry;
      return entry;
    },
    create: async ({ conversationId }) => {
      const now = new Date().toISOString();
      const entry = ConversationMetadataSchema.parse({ conversationId, title: '新对话', createdAt: now, updatedAt: now, archived: false });
      conversations.push(entry);
      return entry;
    },
  }),
  implement(pinsContract, {
    read: async () => pins,
    set: async ({ conversationId, pinned }) => {
      const rest = pins.conversationIds.filter(id => id !== conversationId);
      pins = ConversationPinsSchema.parse({ ...pins, revision: pins.revision + 1, conversationIds: pinned ? [...rest, conversationId] : rest });
      return pinReply();
    },
    reorder: async ({ expectedRevision, conversationIds }) => {
      if (expectedRevision !== pins.revision) throw new VineError('pins_conflict');
      pins = ConversationPinsSchema.parse({ manualOrder: true, revision: pins.revision + 1, conversationIds });
      return pinReply();
    },
  }),
  ...own,
];

/** The same contracts as the desktop, answered in the page: inputs and outputs are validated exactly as Heartwood would. */
const bridge: WivynBridge = {
  async call(vine, method, input = {}) {
    const target = vines.find(item => item.name === vine);
    if (!target) throw new Error('unknown_vine');
    try { return await target.call(method, input); }
    catch (error) { throw new Error(error instanceof VineError ? error.code : 'vine_failed'); }
  },
  on: listen,
};
window.wivyn = bridge;
