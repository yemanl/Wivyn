// Development-only background tasks and file Actions for the preview. Every value is parsed by its
// contract, writes change the world like the Engine would, and all text is synthetic.
import {
  ActionResultSchema, ActivityEventSchema, ReviewedTaskAdmissionSchema, TaskLifecycleSchema, TaskSummarySchema,
  type ActionResult, type ConversationMetadata, type DesktopBridge, type ReviewedTaskAdmission, type TaskLifecycle, type TaskResult,
} from '@wivyn/contracts';

const id = () => crypto.randomUUID();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const budget = { modelRequests: 8, toolCalls: 16, durationMs: 600_000 };
const fail = (code: string) => Promise.reject(new Error(code));
const hex = (c: string) => c.repeat(64);

type World = { tasks: Map<string, TaskLifecycle>; results: Map<string, TaskResult> };

/**
 * ?tasks=lose loses the reply of the next task start after the task has started; ?tasks=retained
 * starts with one saved confirmation that never reached the Engine; ?tasks=full refuses a start
 * before saving it.
 */
export function tasksPreview(params: URLSearchParams, conversations: ConversationMetadata[], { tasks, results }: World) {
  const scenario = params.get('tasks');
  let loseNext = scenario === 'lose';
  const [chat, second, third] = [0, 1, 2].map((i): string => conversations[i]?.conversationId ?? id()) as [string, string, string];

  const set = (value: unknown) => { const parsed = TaskLifecycleSchema.parse(value); tasks.set(parsed.task.taskId, parsed); return parsed; };
  const make = (conversationId: string, content: string, status: TaskLifecycle['task']['status'], extra: Partial<TaskLifecycle> & { reason?: TaskLifecycle['task']['reason']; used?: [number, number]; at?: number } = {}) => {
    const { reason = 'none', used = [3, 5], at = 30, ...rest } = extra;
    const settled = status !== 'queued' && status !== 'running';
    return set({
      task: { schemaVersion: 1, taskId: id(), conversationId, requestId: id(), content, status, cancelRequested: false, reason, answer: null },
      resultId: null, archived: false, attentionClosedAt: null, retryOf: null, createdAt: ago(at), settledAt: settled ? ago(at - 4) : null,
      execution: status === 'queued' ? null : { scope: 'since_admission', startsAt: ago(at), limit: budget, modelRequests: used[0], toolCalls: used[1], deadline: ahead(10), stopped: settled },
      ...rest,
    });
  };
  if (scenario !== 'empty') {
    make(chat, '调研三款本地优先笔记应用的同步方案，比较冲突处理、离线编辑和导出格式，最后给一个推荐。', 'running', { at: 6 });
    make(third, '把「比较两种本地向量索引」里的测试脚本整理成可以重复运行的版本。', 'queued', { at: 1 });
    make(second, '根据这周的对话起草周报。', 'failed', { reason: 'provider_unavailable', used: [2, 1], at: 60 * 5 });
    make(third, '下载并解析 2025 年的全部基准测试结果。', 'cancelled', { used: [4, 9], at: 60 * 30, archived: true });
  }

  const summary = (task: TaskLifecycle) => TaskSummarySchema.parse({
    taskId: task.task.taskId, conversationId: task.task.conversationId, requestId: task.task.requestId,
    status: task.task.status, cancelRequested: task.task.cancelRequested, reason: task.task.reason, preview: task.task.content.slice(0, 240),
    resultId: task.resultId, archived: task.archived, attentionClosedAt: task.attentionClosedAt, retryOf: task.retryOf,
    createdAt: task.createdAt, settledAt: task.settledAt, execution: task.execution,
  });
  const update = (taskId: string, change: (task: TaskLifecycle) => unknown) => { const task = tasks.get(taskId); return task ? set(change(task)) : null; };

  // Main's saved confirmations, one per conversation at most.
  const custody = new Map<string, ReviewedTaskAdmission>();
  if (scenario === 'retained') {
    const entry = ReviewedTaskAdmissionSchema.parse({
      taskId: id(), conversationId: second, requestId: id(), retryOf: null, budget, capabilities: [],
      content: '把下周的会议安排整理成一张表，标出可以合并的会。',
    });
    custody.set(entry.conversationId, entry);
  }
  const startFrom = (input: ReviewedTaskAdmission) => {
    if (tasks.has(input.taskId)) return tasks.get(input.taskId)!;
    const task = set({
      task: { schemaVersion: 1, taskId: input.taskId, conversationId: input.conversationId, requestId: input.requestId, content: input.content, status: 'queued', cancelRequested: false, reason: 'none', answer: null },
      resultId: null, archived: false, attentionClosedAt: null, retryOf: input.retryOf, createdAt: new Date().toISOString(), settledAt: null, execution: null,
    });
    setTimeout(() => update(input.taskId, t => ({ ...t, task: { ...t.task, status: 'running' }, execution: { scope: 'since_admission', startsAt: new Date().toISOString(), limit: input.budget, modelRequests: 1, toolCalls: 0, deadline: ahead(10), stopped: false } })), 2_500);
    return task;
  };
  const exact = (input: ReviewedTaskAdmission) => {
    const saved = custody.get(input.conversationId);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(input)) throw new Error('confirmation_conflict');
    return saved;
  };
  const compare = (input: ReviewedTaskAdmission) => ({ input: exact(input), disposition: tasks.has(input.taskId) ? 'matched' as const : 'absent' as const });

  const capabilityList = [{ id: id(), label: '读取工作区文件' }, { id: id(), label: 'Web 访问' }, { id: id(), label: 'MCP · GitHub' }];

  const proactive: Partial<DesktopBridge['proactive']> = {
    tasks: async ({ conversationId, archived = false, cursor, limit = 16 }) => {
      const all = [...tasks.values()].filter(t => t.task.conversationId === conversationId && t.archived === archived).map(summary);
      const offset = cursor ? Number(cursor.slice(2)) : 0;
      return { items: all.slice(offset, offset + limit), next: offset + limit < all.length ? `p:${offset + limit}` : null };
    },
    archive: async ({ taskId, archived }) => { const task = update(taskId, t => ({ ...t, archived })); return task ? summary(task) : fail('not_found'); },
    closeAttention: async ({ taskId }) => {
      const task = update(taskId, t => ({ ...t, attentionClosedAt: t.attentionClosedAt ?? new Date().toISOString() }));
      return task ? summary(task) : fail('not_found');
    },
    capabilities: async () => capabilityList,
    admit: async raw => {
      const input = ReviewedTaskAdmissionSchema.parse(raw);
      if (scenario === 'full') throw new Error('confirmation_not_attempted');
      const prior = custody.get(input.conversationId);
      if (prior) { exact(input); if (tasks.has(input.taskId)) throw new Error('confirmation_conflict'); }
      custody.set(input.conversationId, input);
      await new Promise(resolve => setTimeout(resolve, 500));
      const active = [...tasks.values()].filter(t => t.task.status === 'queued' || t.task.status === 'running').length;
      if (active >= 4) throw new Error('capacity');
      const task = startFrom(input);
      if (loseNext) { loseNext = false; throw new Error('runtime_unavailable'); }
      return summary(task);
    },
    confirmations: {
      summaries: async () => [...custody.values()].map(({ conversationId, taskId, requestId }) => ({ conversationId, taskId, requestId })),
      read: async binding => { const e = custody.get(binding.conversationId); return e && e.requestId === binding.requestId ? e : fail('confirmation_conflict'); },
      reconcile: async input => compare(input),
      retry: async input => { if (compare(input).disposition !== 'absent') throw new Error('confirmation_conflict'); startFrom(input); },
      acknowledge: async ({ input }) => { if (compare(input).disposition !== 'matched') throw new Error('confirmation_conflict'); custody.delete(input.conversationId); },
      release: async input => { if (compare(input).disposition !== 'absent') throw new Error('confirmation_conflict'); custody.delete(input.conversationId); },
    },
  };

  // A running task's activity: a few tools, then a growing draft of its answer.
  const streams = new Map<string, { taskId: string; seq: number; generation: string }>();
  const execution: Pick<DesktopBridge['execution'], 'attachTask' | 'tasks'> = {
    attachTask: async ({ taskId }) => {
      if (!tasks.has(taskId)) throw new Error('not_found');
      const streamId = id();
      streams.set(streamId, { taskId, seq: 0, generation: id() });
      return { streamId };
    },
    tasks: {
      create: () => fail('not_available'), list: () => fail('not_available'), get: () => fail('not_available'),
      cancel: async ({ taskId }) => {
        const task = update(taskId, t => ({ ...t, task: { ...t.task, cancelRequested: true } }));
        if (!task) return fail('not_found');
        setTimeout(() => update(taskId, t => ({ ...t, task: { ...t.task, status: 'cancelled' }, settledAt: new Date().toISOString(), execution: t.execution && { ...t.execution, stopped: true } })), 2_000);
        return task.task;
      },
    },
  };
  const tools = ['web_search', 'web_fetch', 'web_fetch', 'read_text_file'] as const;
  const pollTask = (streamId: string) => {
    const stream = streams.get(streamId)!;
    stream.seq += 1;
    const status = tasks.get(stream.taskId)?.task.status === 'queued' ? 'queued' : 'tools';
    const steps = status === 'queued' ? 0 : Math.min(tools.length, Math.ceil(stream.seq / 6));
    return [ActivityEventSchema.parse({
      schemaVersion: 1, conversationId: stream.taskId, streamId, seq: stream.seq, snapshotGeneration: stream.generation, kind: stream.seq === 1 ? 'snapshot' : 'update',
      projection: {
        status, requests: [], windowed: false,
        tools: tools.slice(0, steps).map((name, i) => ({ id: String(i).padStart(32, 'a'), name, status: i < steps - 1 ? 'completed' : 'running' })),
        provisional: steps >= 3 ? { text: '三款应用都把本地数据库当作唯一事实来源，区别主要在冲突处理上：第一款用 CRDT 自动合并，第二款保留两个版本让你选……', truncated: false } : null,
      },
    })];
  };

  // File Actions Wivyn proposed in the first conversation, plus one interrupted write in the third.
  const actions = new Map<string, ActionResult[]>();
  const action = (conversationId: string, operation: 'create_text' | 'replace_text', path: string, before: string | null, after: string, diff: string, status: ActionResult['status'] = 'proposed', reason: ActionResult['reason'] = 'none', minutesAgo = 2) => {
    const value = ActionResultSchema.parse({
      status, reason,
      proposal: {
        schemaVersion: 1, proposalId: id(), conversationId, operation, workspaceIdentity: 'preview-workspace', path, parentIdentity: 'preview-parent',
        baseline: before === null ? null : { digest: hex('a'), identity: 'preview', version: '1', mode: 0o644 },
        content: after, proposedDigest: hex('b'), preview: { before, after, diff }, previewDigest: hex('c'),
        createdAt: Date.now() - minutesAgo * 60_000, expiresAt: Date.now() + (10 - minutesAgo) * 60_000, proposalDigest: hex('d'),
      },
    });
    actions.set(conversationId, [...(actions.get(conversationId) ?? []), value]);
  };
  if (scenario !== 'empty') {
    action(chat, 'create_text', 'notes/2026-10-reading-summary.md', null,
      '# 本周阅读摘要\n\n## 本地优先软件\n- 同步冲突的两种处理方式\n- CRDT 例子值得细读\n\n## 桌面应用安全\n- Electron 沙箱与 preload 的取舍\n', '');
    const before = '# 阅读笔记\n\n- 第一章\n- 第二章\n';
    const after = '# 阅读笔记\n\n- 第一章：结构\n- 第二章：例子\n- 第三章：练习\n';
    action(chat, 'replace_text', 'notes/reading.md', before, after,
      '--- notes/reading.md\n+++ notes/reading.md\n@@ -1,4 +1,5 @@\n # 阅读笔记\n \n-- 第一章\n-- 第二章\n+- 第一章：结构\n+- 第二章：例子\n+- 第三章：练习\n', 'proposed', 'none', 1);
    action(third, 'create_text', 'bench/run.sh', null, '#!/bin/sh\nnode bench/index.mjs --notes 100000\n', '', 'uncertain', 'interrupted', 12);
    action(third, 'create_text', 'bench/README.md', null, '# 基准测试\n\n运行 `bench/run.sh`。\n', '', 'approved', 'none', 8);
  }
  const replace = (next: ActionResult) => {
    const list = actions.get(next.proposal.conversationId) ?? [];
    actions.set(next.proposal.conversationId, list.map(entry => (entry.proposal.proposalId === next.proposal.proposalId ? next : entry)));
    return next;
  };
  const find = (proposalId: string, conversationId: string) => actions.get(conversationId)?.find(entry => entry.proposal.proposalId === proposalId);
  const capabilities: Pick<DesktopBridge['capabilities'], 'actions' | 'decide' | 'resume'> = {
    actions: async conversationId => actions.get(conversationId) ?? [],
    decide: async ({ proposalId, conversationId, decision }) => {
      const found = find(proposalId, conversationId);
      if (!found) return fail('not_found');
      if (found.status !== 'proposed') return found;
      if (found.proposal.expiresAt <= Date.now()) return replace({ ...found, status: 'stale', reason: 'expired' });
      return replace(decision === 'approve' ? { ...found, status: 'applied' } : { ...found, status: 'denied', reason: 'user_denied' });
    },
    resume: async ({ proposalId, conversationId }) => {
      const found = find(proposalId, conversationId);
      return found ? replace({ ...found, status: 'applied' }) : fail('not_found');
    },
  };

  return { proactive, execution, capabilities, ownsStream: (streamId: string) => streams.has(streamId), pollTask, detachTask: (streamId: string) => streams.delete(streamId) };
}
