// Development-only stand-in for the Electron preload bridge so the renderer can be
// designed in a plain browser. Never imported by src/ and never part of `vite build`.
import type { ConversationMetadata, DesktopBridge, Snapshot } from '@wivyn/contracts';
import * as features from './mock-features';

type Request = Snapshot['requests'][number];
const params = new URLSearchParams(location.search);
const agent = (params.get('agent') ?? 'ready') as Snapshot['progress']['agent'];
const now = () => new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const conversations: ConversationMetadata[] = [
  { conversationId: id(1), title: 'Kyoto trip in April', createdAt: ago(600), updatedAt: ago(3), archived: false },
  { conversationId: id(2), title: 'Weekly reading notes', createdAt: ago(3000), updatedAt: ago(200), archived: false },
  { conversationId: id(3), title: 'Rewrite the onboarding email', createdAt: ago(5000), updatedAt: ago(1400), archived: false },
  { conversationId: id(4), title: 'Tax documents checklist', createdAt: ago(9000), updatedAt: ago(4000), archived: false },
  { conversationId: id(5), title: 'Old draft ideas', createdAt: ago(20000), updatedAt: ago(19000), archived: true },
];
const answered = (n: number, message: string, answer: string): Request =>
  ({ requestId: id(100 + n) as Request['requestId'], message, durable: true, outcome: { status: 'answered', answer } });
const history = new Map<string, Request[]>([
  [id(1), params.get('empty') ? [] : [
    answered(1, '四月想去京都五天，帮我排一个不赶的行程。', '好。按“上午一处、下午一处、傍晚留白”的节奏排：\n\n第一天抵达后只去鸭川散步，晚上在先斗町吃饭。第二天上午南禅寺和哲学之道，下午银阁寺。第三天岚山，早上八点前到竹林，人会少很多。第四天伏见稻荷，往上走到四之辻就可以折返。第五天留给锦市场和收拾行李。\n\n四月上旬是樱花季，住宿最好现在就订。'),
    answered(2, '哲学之道那天下雨的话怎么办？', '雨天反而适合：南禅寺的水路阁和法然院的苔庭在雨里更好看，人也少。把银阁寺换成附近的白沙村庄桥本关雪纪念馆，室内为主，走廊可以看雨。'),
    ...(params.get('pending') ? [{ requestId: id(199) as Request['requestId'], message: '把这个行程整理成一张表。', durable: true as const, outcome: { status: 'pending' as const } }] : []),
    ...(params.get('failed') ? [{ requestId: id(198) as Request['requestId'], message: '顺便查一下当天的天气。', durable: true as const, outcome: { status: 'failed' as const, code: 'provider_failed' as const } }] : []),
  ]],
  [id(2), [answered(3, '这周读完了《置身事内》，帮我整理三条要点。', '1. 地方政府是经济发展的直接参与者，而不只是监管者。\n2. 土地财政把城市化和债务绑在一起。\n3. 理解政策要看激励，而不只看文件。')]],
]);
let pins = { revision: 1, conversationIds: [id(1)] };

const snapshot = (conversationId: string): Snapshot => ({
  schemaVersion: 1, conversationId: conversationId as Snapshot['conversationId'], requests: history.get(conversationId) ?? [],
  progress: { durable: false, observedAt: now(), agent, state: 'idle' },
});
const unavailable = () => Promise.reject(new Error('Not available in the design preview'));
// Unimplemented methods warn so a panel error in the preview is easy to trace.
const traced = <T extends object>(name: string, target: T) => new Proxy(target, { get: (object, key) => {
  if (key in object || typeof key === 'symbol' || key === 'then' || ['runNowRequests', 'confirmations', 'legacyAck', 'occurrence'].includes(key)) return (object as Record<string | symbol, unknown>)[key];
  return (...args: unknown[]) => { console.warn(`[preview] ${name}.${String(key)} not mocked`, args); return unavailable(); };
} });
let selected = id(1);

const bridge: DesktopBridge = {
  pins: {
    read: async () => pins,
    set: async ({ conversationId, pinned }) => (pins = { revision: pins.revision + 1, conversationIds: pinned ? [...pins.conversationIds, conversationId] : pins.conversationIds.filter(item => item !== conversationId) }),
    reorder: async ({ conversationIds }) => (pins = { revision: pins.revision + 1, conversationIds }),
  },
  desktopStatus: async () => ({ resident: 'disabled', notification: 'disabled', navigation: null }),
  proactive: traced('proactive', features.proactive), execution: traced('execution', features.execution), automaticMemory: traced('automaticMemory', features.automaticMemory), memory: traced('memory', features.memory),
  capabilities: new Proxy({
    attach: async () => ({ streamId: id(900) }), poll: async () => [], detach: async () => null,
    actions: async () => [], skills: features.skills, setSkill: features.setSkill, readSkill: features.readSkill,
  }, { get: (target, key) => (target as Record<string | symbol, unknown>)[key] ?? unavailable }) as DesktopBridge['capabilities'],
  getHealth: async () => ({ schemaVersion: 1, service: 'wivyn-engine', status: 'ok', runtime: 'pi-durable', agent }),
  listConversations: async () => ({ schemaVersion: 2, conversations, selectedConversationId: selected as never, selectionWarning: null }),
  selectConversation: async conversationId => { selected = conversationId; },
  createConversation: async conversationId => {
    const entry = { conversationId: conversationId as never, title: 'New conversation', createdAt: now(), updatedAt: now(), archived: false };
    conversations.unshift(entry); return entry;
  },
  updateConversation: async input => {
    const entry = conversations.find(item => item.conversationId === input.conversationId)!;
    if (input.action === 'rename') entry.title = input.title; else entry.archived = input.archived;
    return entry;
  },
  getConversation: async conversationId => ({ snapshot: snapshot(conversationId ?? selected), pending: null }),
  submitMessage: async input => {
    const list = history.get(input.conversationId) ?? [];
    const request: Request = { requestId: input.requestId, message: input.message, durable: true, outcome: { status: 'pending' } };
    history.set(input.conversationId, [...list, request]);
    setTimeout(() => { request.outcome = { status: 'answered', answer: '收到。这是设计预览里的模拟回答，用来看排版和节奏。' }; }, 2400);
    return { schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true };
  },
};
window.wivyn = bridge;
