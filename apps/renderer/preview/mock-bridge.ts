// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
// Query: ?agent=not_configured etc., ?engine=down (health fails), ?conversations=0 (empty list), ?pins=lose.
import { ConversationMetadataSchema, ConversationPinsSchema, HealthSchema, type ConversationMetadata, type ConversationPins, type DesktopBridge } from '@wivyn/contracts';

const params = new URLSearchParams(location.search);
const agent = params.get('agent') ?? 'ready';
const engineDown = params.get('engine') === 'down';

const sample = (title: string, minutesAgo: number, archived = false) => ConversationMetadataSchema.parse({
  conversationId: crypto.randomUUID(), title, archived,
  createdAt: new Date(Date.now() - minutesAgo * 60_000 - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});
const conversations: ConversationMetadata[] = params.get('conversations') === '0' ? [] : [
  sample('整理本周的阅读笔记', 3),
  sample('给 Routine 写一份每日摘要', 40),
  sample('比较两种本地向量索引', 180),
  sample('旧的旅行计划', 4000, true),
];
let selected: string | null = conversations[0]?.conversationId ?? null;
let pins: ConversationPins = ConversationPinsSchema.parse({ revision: 1, conversationIds: conversations.slice(1, 2).map(item => item.conversationId) });
// ?pins=lose drops the reply of the next pin write after applying it, to exercise the retry path.
let loseNextPinReply = params.get('pins') === 'lose';
const pinReply = () => {
  if (loseNextPinReply) { loseNextPinReply = false; return Promise.reject(new Error('runtime_unavailable')); }
  return Promise.resolve(pins);
};

const implemented: Partial<DesktopBridge> = {
  getHealth: async () => {
    if (engineDown) throw new Error('runtime_unavailable');
    return HealthSchema.parse({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent });
  },
  listConversations: async () => ({ schemaVersion: 2, conversations: [...conversations], selectedConversationId: selected as never, selectionWarning: null }),
  selectConversation: async id => { selected = id; },
  updateConversation: async input => {
    const index = conversations.findIndex(item => item.conversationId === input.conversationId);
    const entry = ConversationMetadataSchema.parse({ ...conversations[index]!, ...(input.action === 'archive' ? { archived: input.archived } : { title: input.title }) });
    conversations[index] = entry;
    return entry;
  },
  pins: {
    read: async () => pins,
    set: async ({ conversationId, pinned }) => {
      const rest = pins.conversationIds.filter(id => id !== conversationId);
      pins = ConversationPinsSchema.parse({ ...pins, revision: pins.revision + 1, conversationIds: pinned ? [...rest, conversationId] : rest });
      return pinReply();
    },
    reorder: async ({ expectedRevision, conversationIds }) => {
      if (expectedRevision !== pins.revision) throw new Error('pins_conflict');
      pins = ConversationPinsSchema.parse({ manualOrder: true, revision: pins.revision + 1, conversationIds });
      return pinReply();
    },
  },
  createConversation: async id => {
    const now = new Date().toISOString();
    const entry = ConversationMetadataSchema.parse({ conversationId: id, title: '新对话', createdAt: now, updatedAt: now, archived: false });
    conversations.push(entry);
    return entry;
  },
};

// Methods the preview does not back yet reject loudly, so a missing mock is easy to trace.
window.wivyn = new Proxy(implemented, {
  get: (target, key) => {
    if (typeof key === 'symbol' || key === 'then') return undefined;
    if (key in target) return target[key as keyof DesktopBridge];
    return () => { console.warn(`[preview] window.wivyn.${key} is not mocked`); return Promise.reject(new Error('Not available in the design preview')); };
  },
}) as DesktopBridge;
