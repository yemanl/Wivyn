// Development-only sample data for the feature panels in the design preview.
// `pnpm --filter @wivyn/renderer exec tsx preview/check-mocks.ts` parses every value with the real contracts.
import type { DesktopBridge, InboxItem, MemoryRecord, Occurrence, Routine, RoutineProposalView, TaskLifecycle, TaskResult, TaskSummary } from '@wivyn/contracts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hex = (c: string) => c.repeat(64);
const ago = (minutes: number) => new Date(Date.UTC(2026, 9, 23, 9, 0) - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(Date.UTC(2026, 9, 23, 9, 0) + minutes * 60_000).toISOString();
const conversation = id(1);
const budget = { modelRequests: 8, toolCalls: 16, durationMs: 600_000 };
const capabilities = [{ id: id(700), label: 'Web research' }, { id: id(701), label: 'Read ~/Documents/Travel' }];

export const routines: Routine[] = [
  { routineId: id(300), conversationId: conversation, title: 'Morning weather for Kyoto', content: '每天早上七点查京都天气，下雨的话提醒我带伞。', schedule: { kind: 'daily', zone: 'Asia/Shanghai', time: '07:00' }, capabilities: [capabilities[0]!], budget, revision: 2, status: 'active', confirmedAt: ago(4000), nextAt: ahead(1320) },
  { routineId: id(301), conversationId: conversation, title: 'Weekly reading digest', content: '每周日晚上把这周的读书笔记整理成三条要点。', schedule: { kind: 'weekly', zone: 'Asia/Shanghai', time: '21:00', weekdays: [7] }, capabilities: [], budget, revision: 1, status: 'paused', confirmedAt: ago(9000), nextAt: null },
];
export const occurrences: Occurrence[] = [
  { occurrenceId: id(310), routineId: id(300), revision: 2, kind: 'scheduled', scheduledAt: ago(120), taskId: id(400), status: 'settled', reason: 'none' },
  { occurrenceId: id(311), routineId: id(300), revision: 2, kind: 'scheduled', scheduledAt: ago(1560), taskId: null, status: 'missed', reason: 'connection_required' },
];
export const proposal: RoutineProposalView = {
  state: 'pending',
  proposal: { proposalId: id(320), routineId: id(302), expectedRevision: 0, conversationId: conversation, title: 'Cherry blossom forecast', content: '三月起每周一查一次京都樱花预报。', schedule: { kind: 'weekly', zone: 'Asia/Shanghai', time: '09:00', weekdays: [1] }, capabilities: [capabilities[0]!], budget, digest: hex('a'), expiresAt: ahead(12) },
};
const taskExecution = { scope: 'since_admission' as const, startsAt: ago(121), limit: budget, modelRequests: 3, toolCalls: 2, deadline: ago(111), stopped: false };
export const tasks: TaskSummary[] = [
  { taskId: id(400), conversationId: conversation, requestId: id(410), status: 'completed', cancelRequested: false, reason: 'none', preview: '查京都今天的天气，下雨的话提醒我带伞。', resultId: id(420), archived: false, attentionClosedAt: null, retryOf: null, createdAt: ago(121), settledAt: ago(118), execution: taskExecution },
  { taskId: id(401), conversationId: conversation, requestId: id(411), status: 'needs_attention', cancelRequested: false, reason: 'uncertain_effect', preview: '把行程表保存到 ~/Documents/Travel/kyoto.md', resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: ago(300), settledAt: ago(296), execution: { ...taskExecution, stopped: true } },
  { taskId: id(402), conversationId: conversation, requestId: id(412), status: 'running', cancelRequested: false, reason: 'none', preview: '比较三家岚山附近的旅馆价格。', resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: ago(2), settledAt: null, execution: { ...taskExecution, startsAt: ago(2), deadline: ahead(8), modelRequests: 1, toolCalls: 1 } },
];
export const result: TaskResult = {
  resultId: id(420), taskId: id(400), conversationId: conversation, requestId: id(410), routineId: id(300), occurrenceId: id(310),
  answer: '京都今天多云转小雨，最高 19°C，下午三点后降雨概率 70%。建议带伞。', committedAt: ago(118),
  sources: [{ kind: 'web', label: 'Japan Meteorological Agency', url: 'https://www.jma.go.jp/' }], sourcesKnown: true,
};
export const inbox: InboxItem[] = [
  { itemId: id(500), eventId: id(510), conversationId: conversation, taskId: id(401), routineId: null, target: { kind: 'attention', taskId: id(401) }, createdAt: ago(296), read: false, hidden: false },
  { itemId: id(501), eventId: id(511), conversationId: conversation, taskId: null, routineId: id(302), target: { kind: 'routine_proposal', proposalId: id(320) }, createdAt: ago(3), read: false, hidden: false },
  { itemId: id(502), eventId: id(512), conversationId: conversation, taskId: id(400), routineId: id(300), target: { kind: 'result', resultId: id(420) }, createdAt: ago(118), read: true, hidden: false },
];
export const memories: MemoryRecord[] = [
  { id: id(600), category: 'preference', scope: { kind: 'global' }, text: '旅行喜欢慢节奏，每天最多安排两处景点。', source: { kind: 'manual' }, authority: 'user', createdAt: ago(9000), updatedAt: ago(9000), revision: 1 },
  { id: id(601), category: 'project_fact', scope: { kind: 'project', projectKey: 'kyoto-trip' }, text: '四月上旬去京都，五天四晚。', source: { kind: 'auto', conversationId: conversation, requestId: id(101), evidenceHash: hex('b') }, authority: 'automatic', identity: { subjectKey: 'kyoto trip', attributeKey: 'dates' }, createdAt: ago(600), updatedAt: ago(600), revision: 1 },
  { id: id(602), category: 'decision', scope: { kind: 'global' }, text: '读书笔记统一整理成三条要点。', source: { kind: 'manual' }, authority: 'user', createdAt: ago(3000), updatedAt: ago(1200), revision: 2 },
];

function lifecycle(summary: TaskSummary): TaskLifecycle {
  const { status, cancelRequested, reason, preview: content, taskId, conversationId, requestId, ...rest } = summary;
  return { task: { schemaVersion: 1, taskId, conversationId, requestId, content, status, cancelRequested, reason, answer: status === 'completed' ? result.answer : null }, ...rest };
}
const page = <T,>(items: T[]) => ({ items, next: null });

// Custody journals (Main-owned in the app). `?custody=1` seeds one retained entry of each kind.
const seeded = typeof location !== 'undefined' && new URLSearchParams(location.search).has('custody');
export const runNowInput = { conversationId: conversation, routineId: id(300), expectedRevision: 2, requestId: id(330) };
export let runNowEntries = seeded ? [{ input: runNowInput, capturedAt: ago(4) }] : [];
export const admission = { taskId: id(403), conversationId: conversation, requestId: id(413), content: '把行程表保存到 ~/Documents/Travel/kyoto.md', budget, retryOf: null, capabilities: [capabilities[1]!] };
export let confirmationEntries = seeded ? [admission] : [];
const runNowRequests = {
  summaries: async () => runNowEntries,
  read: async () => runNowEntries[0]!,
  reconcile: async (input: typeof runNowInput) => ({ input, disposition: 'absent' as const }),
  retry: async (input: typeof runNowInput) => ({ input, disposition: 'absent' as const }),
  acknowledge: async () => { runNowEntries = []; },
  release: async () => { runNowEntries = []; },
  capture: async () => { throw new Error('unavailable'); },
  legacyAck: async () => { throw new Error('unavailable'); },
};
const confirmations = {
  summaries: async () => confirmationEntries.map(({ conversationId, taskId, requestId }) => ({ conversationId, taskId, requestId })),
  read: async () => confirmationEntries[0]!,
  reconcile: async (input: typeof admission) => ({ input, disposition: 'absent' as const }),
  retry: async () => undefined,
  acknowledge: async () => { confirmationEntries = []; },
  release: async () => { confirmationEntries = []; },
};

export const proactive = {
  runNowRequests, confirmations,
  capabilities: async () => capabilities,
  proposal: async () => proposal,
  pendingProposals: async () => page([{ proposalId: proposal.proposal.proposalId, routineId: proposal.proposal.routineId, conversationId: conversation, title: proposal.proposal.title, expectedRevision: 0, expiresAt: proposal.proposal.expiresAt }]),
  routine: async ({ routineId }: { routineId: string }) => routines.find(item => item.routineId === routineId)!,
  routines: async () => page(routines),
  routinesFiltered: async ({ activeOnly }: { activeOnly?: boolean }) => page(activeOnly ? routines.filter(item => item.status === 'active') : routines),
  occurrences: async ({ routineId }: { routineId: string }) => page(occurrences.filter(item => item.routineId === routineId)),
  tasks: async ({ archived }: { archived?: boolean }) => page(archived ? [] : tasks),
  task: async ({ taskId }: { taskId: string }) => lifecycle(tasks.find(item => item.taskId === taskId)!),
  result: async () => result,
  inbox: async () => page(inbox),
  inboxFiltered: async ({ unreadOnly }: { unreadOnly?: boolean }) => page(unreadOnly ? inbox.filter(item => !item.read) : inbox),
  inboxItem: async ({ itemId }: { itemId: string }) => inbox.find(item => item.itemId === itemId)!,
  decideInbox: async ({ itemId, read, hidden }: { itemId: string; read: boolean; hidden: boolean }) => Object.assign(inbox.find(item => item.itemId === itemId)!, { read, hidden }),
  resident: async () => ({ enabled: false, notifications: false }),
  setResident: async (value: { enabled: boolean; notifications: boolean }) => value,
} as unknown as DesktopBridge['proactive'];

export const memory = {
  list: async () => memories,
  get: async (memoryId: string) => memories.find(item => item.id === memoryId) ?? null,
  search: async ({ query }: { query: string }) => memories.filter(item => item.text.includes(query)),
} as unknown as DesktopBridge['memory'];
let automatic = { enabled: true, available: true, blocked: false };
export const automaticMemory = {
  status: async () => automatic,
  setEnabled: async (enabled: boolean) => (automatic = { ...automatic, enabled }),
} as unknown as DesktopBridge['automaticMemory'];

let skillEnabled = true;
export const skills = async () => ({ schemaVersion: 1 as const, truncated: false, errors: [], skills: [
  { id: hex('c'), name: 'trip-planner', description: 'Plans relaxed multi-day trips with one morning and one afternoon stop.', path: 'trip-planner/SKILL.md', enabled: skillEnabled },
  { id: hex('d'), name: 'reading-notes', description: 'Turns reading notes into three takeaways.', path: 'reading-notes/SKILL.md', enabled: false },
] });
export const setSkill = async (_: string, enabled: boolean) => { skillEnabled = enabled; return skills(); };
export const readSkill = async () => ({ schemaVersion: 1 as const, untrusted: true as const, skill: (await skills()).skills[0]!, instructions: '# Trip planner\n\nPlan one place in the morning and one in the afternoon. Leave evenings open.' });

let web = { enabled: true, provider: 'Brave Search', restartRequired: false };
export const execution = {
  webStatus: async () => web,
  setWeb: async (enabled: boolean) => (web = { ...web, enabled }),
  revokeWeb: async () => (web = { ...web, enabled: false }),
  mcp: { snapshot: async () => ({ servers: [{ id: 'calendar', identity: hex('e'), label: 'Calendar', enabled: true, status: 'connected', error: null, tools: [{ name: 'list_events', identity: hex('f'), description: 'List calendar events in a date range.', inputSchema: {}, enabled: true }] }] }) },
  tasks: { list: async () => [], get: async () => { throw new Error('unavailable'); }, cancel: async () => { throw new Error('unavailable'); } },
} as unknown as DesktopBridge['execution'];
