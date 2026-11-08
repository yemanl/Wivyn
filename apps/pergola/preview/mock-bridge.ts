// Development-only stand-in for the preload bridge, so the UI can be designed in a plain browser.
// Never imported by src/ and never part of `vite build`. Every sample value is parsed by its contract.
import {
  AgentReadinessSchema, ConversationListSchema, ConversationMetadataSchema, ConversationPinsSchema, implement, VineError,
  activity, ask, conversations as conversationsContract, desktop, graft, mcp, models, pins as pinsContract, trellis,
  type ConversationMetadata, type ConversationPins, type Implementation, type WivynBridge,
} from '@wivyn/accord';
import { toast } from 'sonner';
import { transcriptPreview } from './transcript';

const params = new URLSearchParams(location.search);
const agent = AgentReadinessSchema.parse(params.get('agent') ?? 'ready');
const engineDown = params.get('engine') === 'down';

const sample = (title: string, minutesAgo: number, archived = false) => ConversationMetadataSchema.parse({
  conversationId: crypto.randomUUID(), title, archived,
  createdAt: new Date(Date.now() - minutesAgo * 60_000 - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});
const conversations: ConversationMetadata[] = params.get('conversations') === '0' ? [] : [
  sample('整理本周的阅读笔记', 3),
  sample('给周报写一份摘要', 40),
  sample('比较两种本地向量索引', 180),
  sample('旧的旅行计划', 4000, true),
];
/** The preview's `vines.json`. */
const switchedOff = new Set(['title']);
let selected: string | null = conversations[0]?.conversationId ?? null;
let pins: ConversationPins = ConversationPinsSchema.parse({ revision: 1, conversationIds: conversations.slice(1, 2).map(item => item.conversationId) });
// ?pins=lose drops the reply of the next pin write after applying it, to exercise the retry path.
let loseNextPinReply = params.get('pins') === 'lose';
const pinReply = () => {
  if (loseNextPinReply) { loseNextPinReply = false; return Promise.reject(new VineError('runtime_unavailable')); }
  return Promise.resolve(pins);
};

const transcript = transcriptPreview(params, conversations);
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
    async composer({ conversationId }) { return { conversationId, models: [{ id: 'preview', label: 'preview', provider: 'preview' }], current: 'preview', currentProvider: 'preview', context: null }; },
    async choose({ conversationId, modelId }) { return { conversationId, models: [{ id: modelId, label: modelId, provider: 'preview' }], current: modelId, currentProvider: 'preview', context: null }; },
  }),
  implement(graft, {
    async list() {
      return [
        { name: 'example', description: '示例工作流程', path: '~/.wivyn/skills/example/SKILL.md' },
        { name: 'release-wivyn', description: '发布 Wivyn：验证、打 tag、推送。', origin: 'vesper', path: '~/.wivyn/skills/release-wivyn/SKILL.md' },
      ];
    },
    async read({ name }) { return { name, description: '示例工作流程', path: `~/.wivyn/skills/${name}/SKILL.md`, instructions: '按需读取说明，执行后检查结果。' }; },
  }),
  implement(mcp, { async list() { return []; } }),
  implement(trellis, {
    async vines() {
      const none = { tools: [], sections: [], hooks: [], methods: [], requires: [], switchable: true };
      const state = (name: string) => ({ off: switchedOff.has(name), status: switchedOff.has(name) ? 'off' as const : 'loaded' as const });
      return [
        { name: 'pele', description: 'Mermaid 图表绘图指导与 diagram_check 语法预检', source: 'user' as const, ...none, ...state('pele'), tools: [{ name: 'diagram_check', effect: 'none' as const }], sections: ['pele'] },
        { name: 'web', description: '网页读取与搜索（web_fetch 开箱即用，web_search 读取 ~/.wivyn/web.json）', source: 'user' as const, ...none, ...state('web'), tools: [{ name: 'web_fetch', effect: 'none' as const }, { name: 'web_search', effect: 'none' as const }] },
        { name: 'notes', description: '', source: 'user' as const, ...none, off: false, status: 'failed' as const, error: '新版本没有加载成功，仍在运行上一版。', methods: [{ name: 'count', bare: true }] },
        { name: 'tendril', description: 'read、write、edit、bash', source: 'built-in' as const, ...none, off: false, status: 'loaded' as const, switchable: false, tools: [{ name: 'read', effect: 'none' as const }, { name: 'write', effect: 'files' as const }, { name: 'edit', effect: 'files' as const }, { name: 'bash', effect: 'unknown' as const }] },
        { name: 'mcp', description: '连接 MCP 服务器', source: 'built-in' as const, ...none, ...state('mcp') },
        { name: 'title', description: '用第一条消息给新对话命名', source: 'built-in' as const, ...none, ...state('title') },
      ];
    },
    async switch({ name, on }) {
      if (on) switchedOff.delete(name); else switchedOff.add(name);
      return null;
    },
  }),
  // The browser preview has no Main; a link names what would open.
  implement(desktop, {
    async chooseDirectory() { return '/Users/preview/project'; },
    async openLink({ target }) { toast.message(`将打开：${target}`); return null; },
  }),
  implement(activity, transcript.activity),
  implement(ask, transcript.ask),
  implement(conversationsContract, {
    ...transcript.transcript,
    list: async () => ConversationListSchema.parse({ conversations: [...conversations], selectedConversationId: selected }),
    select: async ({ conversationId }) => { selected = conversationId; return null; },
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
];

/** The same contracts as the desktop, answered in the page: inputs and outputs are validated exactly as Heartwood would. */
const bridge: WivynBridge = {
  async call(vine, method, input = {}) {
    const target = vines.find(item => item.name === vine);
    if (!target) throw new Error('unknown_vine');
    try { return await target.call(method, input); }
    catch (error) { throw new Error(error instanceof VineError ? error.code : 'vine_failed'); }
  },
  on: () => () => {},
};
window.wivyn = bridge;
