// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
import {
  ConversationMetadataSchema, ConversationPinsSchema, DesktopConversationListSchema, HealthSchema, InboxFilteredInputSchema, InboxFilteredPageSchema,
  InboxItemSchema, type ConversationMetadata, type ConversationPins, type DesktopBridge,
} from '@wivyn/accord';
import { toast } from 'sonner';
import { memoryPreview } from './memory';
import { proactivePreview } from './proactive';
import { settingsPreview } from './settings';
import { tasksPreview } from './tasks';
import { transcriptPreview } from './transcript';

const params = new URLSearchParams(location.search);
const agent = params.get('agent') ?? 'ready';
const engineDown = params.get('engine') === 'down';
const unreadScenario = params.get('unread');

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

const inboxItems = Array.from({ length: 100 }, () => InboxItemSchema.parse({
  itemId: crypto.randomUUID(), eventId: crypto.randomUUID(), conversationId: crypto.randomUUID(),
  taskId: null, routineId: null, target: { kind: 'result', resultId: crypto.randomUUID() },
  createdAt: new Date().toISOString(), read: false, hidden: false,
}));
let unreadPoll = 0;
let unreadTotal = 3;
// ?unread=… keeps the badge scenarios; otherwise the Inbox world backs every read.
const unreadPreview: DesktopBridge['proactive']['inboxFiltered'] = async raw => {
    const input = InboxFilteredInputSchema.parse(raw);
    if (engineDown) throw new Error('runtime_unavailable');
    if (unreadScenario === 'loading') return new Promise<never>(() => {});
    if (!input.cursor) {
      unreadPoll += 1;
      unreadTotal = unreadScenario === '0' ? 0 : unreadScenario === '100' ? 100 : unreadScenario === 'updates' && unreadPoll % 2 === 0 ? 5 : 3;
      return InboxFilteredPageSchema.parse({ items: [], next: unreadTotal ? 'preview:0' : null });
    }
    if (unreadScenario === 'error') throw new Error('runtime_unavailable');
    if (!/^preview:\d+$/.test(input.cursor)) throw new Error('invalid_cursor');
    const offset = Number(input.cursor.slice('preview:'.length));
    const visible = input.hidden ? [] : inboxItems.slice(0, unreadTotal);
    const end = offset + input.limit;
    return InboxFilteredPageSchema.parse({ items: visible.slice(offset, end), next: end < visible.length ? `preview:${end}` : null });
};
const world = proactivePreview(params, conversations);
const settings = settingsPreview(params);
const work = tasksPreview(params, conversations, world);
const proactive: Partial<DesktopBridge['proactive']> = {
  ...world.proactive,
  ...settings.proactive,
  ...work.proactive,
  inboxFiltered: async raw => {
    if (engineDown) throw new Error('runtime_unavailable');
    return unreadScenario ? unreadPreview(raw) : world.proactive.inboxFiltered!(raw);
  },
};
const unavailable = (name: string) => () => {
  console.warn(`[preview] window.wivyn.${name} is not mocked`);
  return Promise.reject(new Error('Not available in the design preview'));
};

const transcript = transcriptPreview(params, conversations);
const { memory, automaticMemory } = memoryPreview(params, conversations);
const implemented: Partial<Omit<DesktopBridge, 'proactive' | 'capabilities'>> & { proactive: Partial<DesktopBridge['proactive']>; capabilities: Partial<DesktopBridge['capabilities']> } = {
  memory,
  settings: {
    async discover() { return []; },
    async test() {},
    async get() { return { modelSource: 'none', model: null, skills: [{ name: 'example', description: '示例工作流程', path: '~/.wivyn/skills/example/SKILL.md' }], vines: [{ name: 'Pele', description: 'Mermaid 图表绘图指导与 diagram_check 语法预检', status: 'loaded' as const }, { name: 'Web', description: '网页读取与搜索（web_fetch 开箱即用，web_search 读取 ~/.wivyn/web.json）', status: 'loaded' as const }] }; },
    async model(input) { return { modelSource: 'file', model: { providers: input.providers.map(({ apiKey: _, ...p }) => ({ ...p, configured: true })), defaultModel: input.defaultModel, compaction: input.compaction, configured: true }, skills: [], vines: [] }; },
    async skill(name) { return { name, description: '示例工作流程', path: `~/.wivyn/skills/${name}/SKILL.md`, instructions: '按需读取说明，执行后检查结果。' }; },
  },
  automaticMemory,
  getConversation: transcript.getConversation,
  submitMessage: transcript.submitMessage,
  cancelTurn: transcript.cancelTurn,
  answerAsk: transcript.answerAsk,
  // The browser preview has no Main; a link names what would open.
  openLink: async target => { toast.message(`将打开：${target}`); },
  execution: { ...settings.execution, ...work.execution } as DesktopBridge['execution'],
  desktopStatus: settings.desktopStatus,
  capabilities: new Proxy({
    ...transcript.capabilities, ...settings.capabilities,
    // Task streams live in the tasks world; conversation streams in the transcript's.
    poll: async (streamId: string) => (work.ownsStream(streamId) ? work.pollTask(streamId) : transcript.capabilities.poll(streamId)),
    detach: async (streamId: string) => (work.detachTask(streamId) ? null : transcript.capabilities.detach(streamId)),
  }, {
    get: (target, key) => {
      if (typeof key === 'symbol' || key === 'then') return undefined;
      return Reflect.get(target, key) ?? unavailable(`capabilities.${key}`);
    },
  }),
  proactive: new Proxy(proactive, {
    get: (target, key) => {
      if (typeof key === 'symbol' || key === 'then') return undefined;
      return Reflect.get(target, key) ?? unavailable(`proactive.${key}`);
    },
  }),
  getHealth: async () => {
    if (engineDown) throw new Error('runtime_unavailable');
    return HealthSchema.parse({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent });
  },
  listConversations: async () => DesktopConversationListSchema.parse({ schemaVersion: 2, conversations: [...conversations], selectedConversationId: selected, selectionWarning: null }),
  selectConversation: async id => { selected = id; },
  updateConversation: async input => {
    const index = conversations.findIndex(item => item.conversationId === input.conversationId);
    const entry = ConversationMetadataSchema.parse({ ...conversations[index]!, ...(input.action === 'archive' ? { archived: input.archived } : input.action === 'rename' ? { title: input.title } : { project: input.cwd ? { cwd: input.cwd, branch: null } : null }) });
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
    return unavailable(key);
  },
}) as DesktopBridge;
