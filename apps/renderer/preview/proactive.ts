// Development-only Inbox and Routines world for the preview. Every value is parsed by its contract,
// writes change the world like the Engine would, and all text is synthetic.
import {
  InboxFilteredInputSchema, InboxItemSchema, OccurrenceGetInputSchema, OccurrenceGetValueSchema, OccurrenceSchema,
  RoutineProposalSchema, RoutineProposalViewSchema, RoutineSchema, RunNowComparisonSchema, RunNowEntrySchema, RunNowInputSchema,
  RunNowSummariesSchema, TaskLifecycleSchema, TaskResultSchema, sameRunNowInput,
  type ConversationMetadata, type DesktopBridge, type InboxItem, type Occurrence, type Routine,
  type RoutineProposalView, type RunNowComparison, type RunNowEntry, type RunNowInput, type TaskLifecycle, type TaskResult,
} from '@wivyn/contracts';

type Proactive = DesktopBridge['proactive'];
type CapabilitySelection = Routine['capabilities'][number];
const id = () => crypto.randomUUID();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const budget = { modelRequests: 8, toolCalls: 16, durationMs: 600_000 };
const fail = (code: string) => Promise.reject(new Error(code));
const ProposeInputSchema = RoutineProposalSchema.omit({ digest: true, expiresAt: true });

/** ?inbox=empty starts with nothing; ?inbox=lose drops the next confirm or control reply after applying it. */
export function proactivePreview(params: URLSearchParams, conversations: ConversationMetadata[]) {
  const empty = params.get('inbox') === 'empty';
  let loseNext = params.get('inbox') === 'lose';
  // ?edit=lose drops the first propose reply after saving it; ?edit=conflict changes the plan
  // elsewhere right before the first propose lands, so the refused edit must be re-aimed.
  const editMode = params.get('edit');
  let editLose = editMode === 'lose';
  let editConflict = editMode === 'conflict';
  const origin = conversations[1]?.conversationId ?? id();
  const chat = conversations[0]?.conversationId ?? id();

  // Saved selections share identity with the offered list, except 读取工作区文件: it is no longer
  // granted, so a Routine that still carries it shows the stale-selection flow in the editor.
  const WEB: CapabilitySelection = { id: id(), label: 'Web 访问' };
  const SHOT: CapabilitySelection = { id: id(), label: '截图分析' };
  const FILES: CapabilitySelection = { id: id(), label: '读取工作区文件' };
  const offered = [WEB, SHOT];

  const routines = new Map<string, Routine>();
  const routine = (title: string, content: string, schedule: Routine['schedule'], status: Routine['status'], capabilities: CapabilitySelection[] = []) => {
    const value = RoutineSchema.parse({
      routineId: id(), revision: status === 'active' ? 3 : 1, status, conversationId: origin, title, content, schedule,
      capabilities, budget,
      confirmedAt: ago(60 * 24 * 6), nextAt: status === 'active' ? ahead(14 * 60) : null,
    });
    routines.set(value.routineId, value);
    return value;
  };
  const daily = routine('每日阅读摘要', '每天早上整理前一天保存的文章，按主题写一段摘要，标出值得细读的两三篇。', { kind: 'daily', zone: 'Asia/Shanghai', time: '08:00' }, 'active', [WEB]);
  const weekly = routine('每周依赖检查', '每周一检查仓库的依赖有没有安全公告，列出需要升级的包和原因。', { kind: 'weekly', zone: 'Asia/Shanghai', time: '09:30', weekdays: [1] }, 'paused', [FILES]);
  routine('出发前天气提醒', '出发前一天晚上查一下京都的天气，提醒要不要带伞。', { kind: 'once', zone: 'Asia/Tokyo', at: ago(60 * 24 * 3) }, 'ended', [WEB]);

  const occurrences = new Map<string, Occurrence[]>([[daily.routineId, [
    { status: 'admitted', reason: 'none', at: 60 * 10 }, { status: 'settled', reason: 'none', at: 60 * 34 },
    { status: 'missed', reason: 'expired', at: 60 * 58 }, { status: 'settled', reason: 'none', at: 60 * 82 },
  ].map(({ status, reason, at }) => OccurrenceSchema.parse({
    occurrenceId: id(), routineId: daily.routineId, revision: 3, kind: 'scheduled', scheduledAt: ago(at), taskId: status === 'missed' ? null : id(), status, reason,
  }))]]);

  // Run now custody, with Main's semantics: the request is saved before it is forwarded, and one
  // retained request per routine. `?runnow=lose` drops the first capture reply after saving,
  // `?runnow=full` refuses before saving, `?runnow=retained` starts with one kept request.
  const runNowMode = params.get('runnow');
  const runNowLedger = new Map<string, { entry: RunNowEntry; ack: Occurrence }>();
  // Saved occurrences outlive their retained requests, so they live apart from the ledger.
  const runNowOccurrences = new Map<string, Occurrence>();
  let runNowLoseNext = runNowMode === 'lose';
  const runNowReads = new Set<string>();
  // The admitted run's task, created once on the first read that admits it, so 打开对应任务 lands somewhere.
  let runNowTaskId: string | null = null;
  const runNowAck = (input: RunNowInput) => {
    const ack = OccurrenceSchema.parse({
      occurrenceId: id(), routineId: input.routineId, revision: input.expectedRevision, kind: 'run_now',
      scheduledAt: new Date().toISOString(), taskId: null, status: 'reserved', reason: 'none',
    });
    runNowOccurrences.set(ack.occurrenceId, ack);
    return ack;
  };
  const runNowKept = (input: RunNowInput) => {
    const ack = runNowAck(input);
    runNowLedger.set(input.routineId, { entry: RunNowEntrySchema.parse({ input, capturedAt: new Date().toISOString() }), ack });
    return ack;
  };
  if (runNowMode === 'retained') {
    const input = RunNowInputSchema.parse({ routineId: daily.routineId, expectedRevision: daily.revision, requestId: id(), conversationId: origin });
    runNowLedger.set(input.routineId, { entry: RunNowEntrySchema.parse({ input, capturedAt: ago(3) }), ack: runNowAck(input) });
  }
  const runNowCompare = (input: RunNowInput): RunNowComparison => {
    const kept = runNowLedger.get(input.routineId);
    return kept && sameRunNowInput(kept.entry.input, input)
      ? RunNowComparisonSchema.parse({ input, disposition: 'accepted', acknowledgement: kept.ack })
      : RunNowComparisonSchema.parse({ input, disposition: 'absent' });
  };

  const proposals = new Map<string, RoutineProposalView>();
  const proposal = RoutineProposalViewSchema.parse({
    state: 'pending',
    proposal: {
      proposalId: id(), routineId: id(), conversationId: origin, expectedRevision: 0, digest: 'a'.repeat(64), expiresAt: ahead(14),
      title: '周五晚上的周报草稿', content: '每周五晚上根据这周的对话和任务结果，起草一份周报，列出完成的事、卡住的事和下周计划。',
      schedule: { kind: 'weekly', zone: 'Asia/Shanghai', time: '20:00', weekdays: [5] }, capabilities: [FILES], budget,
    },
  });
  proposals.set(proposal.proposal.proposalId, proposal);

  const tasks = new Map<string, TaskLifecycle>();
  const results = new Map<string, TaskResult>();
  const task = (content: string, status: 'completed' | 'needs_attention', answer: string | null, reason: TaskLifecycle['task']['reason'] = 'none') => {
    const taskId = id();
    const resultId = status === 'completed' ? id() : null;
    const value = TaskLifecycleSchema.parse({
      task: { schemaVersion: 1, taskId, conversationId: chat, requestId: id(), content, status, cancelRequested: false, reason, answer },
      resultId, archived: false, attentionClosedAt: null, retryOf: null, createdAt: ago(200), settledAt: ago(150),
      execution: { scope: 'since_admission', startsAt: ago(200), limit: budget, modelRequests: 5, toolCalls: 9, deadline: ahead(10), stopped: status !== 'completed' },
    });
    tasks.set(taskId, value);
    return value;
  };
  const result = (lifecycle: TaskLifecycle, routineId: string | null, minutesAgo: number) => {
    const value = TaskResultSchema.parse({
      resultId: lifecycle.resultId!, taskId: lifecycle.task.taskId, conversationId: lifecycle.task.conversationId, requestId: lifecycle.task.requestId,
      routineId, occurrenceId: routineId ? id() : null, answer: lifecycle.task.answer ?? '', committedAt: ago(minutesAgo), sources: [], sourcesKnown: true,
    });
    results.set(value.resultId, value);
    return value;
  };
  const digest = task('整理昨天保存的文章并写摘要', 'completed',
    '昨天保存了 6 篇文章，分成三组：\n\n1. 本地优先软件：两篇都在讲同步冲突，第二篇的 CRDT 例子值得细读。\n2. 桌面应用的安全边界：讲 Electron 沙箱和 preload 的取舍。\n3. 写作：一篇关于删掉形容词的短文。\n\n建议先读第 1 组第二篇。');
  const index = task('比较两种本地向量索引在 10 万条笔记上的召回率和内存占用', 'completed',
    '在 10 万条笔记上，HNSW 的召回率 0.97、内存 410 MB；IVF-PQ 召回率 0.91、内存 96 MB。\n笔记量在 50 万条以内时建议用 HNSW。');
  const stuck = task('把 notes/ 目录里的旧笔记按年份归档', 'needs_attention', null, 'uncertain_effect');

  const item = (target: InboxItem['target'], minutesAgo: number, read: boolean, extra: Partial<InboxItem> = {}) => InboxItemSchema.parse({
    itemId: id(), eventId: id(), conversationId: chat, taskId: null, routineId: null, target, createdAt: ago(minutesAgo), read, hidden: false, ...extra,
  });
  let items: InboxItem[] = empty ? [] : [
    item({ kind: 'routine_proposal', proposalId: proposal.proposal.proposalId }, 1, false, { conversationId: origin }),
    item({ kind: 'attention', taskId: stuck.task.taskId }, 25, false, { taskId: stuck.task.taskId }),
    item({ kind: 'result', resultId: result(digest, daily.routineId, 10 * 60).resultId }, 10 * 60 - 2, false, { conversationId: origin, routineId: daily.routineId, taskId: digest.task.taskId }),
    item({ kind: 'action_approval', proposalId: id() }, 60 * 30, true),
    item({ kind: 'result', resultId: result(index, null, 60 * 27).resultId }, 60 * 27, true, { taskId: index.task.taskId }),
    item({ kind: 'routine', routineId: weekly.routineId }, 60 * 50, true, { conversationId: origin, routineId: weekly.routineId }),
    item({ kind: 'result', resultId: id() }, 60 * 24 * 9, true, { hidden: true }),
  ];
  if (empty) { routines.clear(); proposals.clear(); }

  const reply = <T>(value: T) => {
    if (loseNext) { loseNext = false; return Promise.reject<T>(new Error('runtime_unavailable')); }
    return Promise.resolve(value);
  };
  const control = (status: Routine['status']): Proactive['pause'] => async ({ routineId, expectedRevision }) => {
    const current = routines.get(routineId);
    if (!current) return fail('not_found');
    if (current.revision !== expectedRevision) return fail('conflict');
    const next = RoutineSchema.parse({ ...current, status, revision: current.revision + 1, nextAt: status === 'active' ? ahead(14 * 60) : null });
    routines.set(routineId, next);
    return reply(next);
  };
  const page = <T>(all: T[], cursor: string | undefined, limit: number) => {
    const offset = cursor ? Number(cursor.slice('p:'.length)) : 0;
    return { items: all.slice(offset, offset + limit), next: offset + limit < all.length ? `p:${offset + limit}` : null };
  };
  // A proposal past its expiry reads as expired, as the Engine does without a write.
  const current = (view: RoutineProposalView): RoutineProposalView =>
    view.state === 'pending' && Date.parse(view.proposal.expiresAt) <= Date.now() ? { ...view, state: 'expired' } : view;

  const proactive: Partial<Proactive> = {
    inboxFiltered: async raw => {
      const input = InboxFilteredInputSchema.parse(raw);
      return page(items.filter(entry => entry.hidden === input.hidden && (!input.unreadOnly || !entry.read)), input.cursor, input.limit);
    },
    decideInbox: async ({ itemId, read, hidden }) => {
      const found = items.find(entry => entry.itemId === itemId);
      if (!found) return fail('not_found');
      const saved = { ...found, read, hidden };
      items = items.map(entry => (entry === found ? saved : entry));
      return saved;
    },
    result: async ({ resultId }) => results.get(resultId) ?? fail('not_found'),
    task: async ({ taskId }) => tasks.get(taskId) ?? fail('not_found'),
    routine: async ({ routineId }) => routines.get(routineId) ?? fail('not_found'),
    proposal: async ({ proposalId }) => { const view = proposals.get(proposalId); return view ? current(view) : fail('not_found'); },
    pendingProposals: async ({ limit = 16 }) => ({
      items: [...proposals.values()].map(current).filter(view => view.state === 'pending').slice(0, limit).map(({ proposal: p }) => ({
        proposalId: p.proposalId, routineId: p.routineId, conversationId: p.conversationId, title: p.title, expectedRevision: p.expectedRevision, expiresAt: p.expiresAt,
      })),
      next: null,
    }),
    confirm: async ({ proposalId, digest: sent }) => {
      const view = proposals.get(proposalId);
      if (!view || view.proposal.digest !== sent) return fail('conflict');
      if (current(view).state === 'expired') return fail('proposal_expired');
      const { proposalId: _, digest: __, expectedRevision, expiresAt: ___, ...definition } = view.proposal;
      const existing = routines.get(view.proposal.routineId);
      const confirmed = RoutineSchema.parse({
        ...(existing ?? {}), ...definition, revision: expectedRevision + 1, status: 'active',
        confirmedAt: new Date().toISOString(),
        nextAt: definition.schedule.kind === 'once' ? definition.schedule.at : ahead(60 * 24 * 2),
      });
      routines.set(confirmed.routineId, confirmed);
      proposals.set(proposalId, { ...view, state: 'confirmed' });
      return reply(confirmed);
    },
    capabilities: async () => offered,
    propose: async raw => {
      const input = ProposeInputSchema.parse(raw);
      const saved = proposals.get(input.proposalId);
      if (saved) {
        // The Engine is idempotent by proposal id: the same content returns the saved preview,
        // different content is a definite conflict.
        const { digest: _d, expiresAt: _e, ...definition } = saved.proposal;
        if (JSON.stringify(definition) !== JSON.stringify(input)) return fail('conflict');
        return saved.proposal;
      }
      if (editConflict) {
        editConflict = false;
        const routine = routines.get(input.routineId);
        if (routine) {
          const time = routine.schedule.kind === 'daily' ? '08:30' : routine.schedule.kind === 'weekly' ? '09:30' : undefined;
          routines.set(routine.routineId, RoutineSchema.parse(time
            ? { ...routine, revision: routine.revision + 1, schedule: { ...routine.schedule, kind: routine.schedule.kind, zone: routine.schedule.zone, time } }
            : { ...routine, revision: routine.revision + 1 }));
        }
        return fail('conflict');
      }
      const routine = routines.get(input.routineId);
      if (routine ? routine.revision !== input.expectedRevision || routine.status === 'ended' : input.expectedRevision !== 0) return fail('conflict');
      for (const [pid, view] of proposals) {
        if (view.state === 'pending' && view.proposal.routineId === input.routineId) proposals.set(pid, { ...view, state: 'superseded' });
      }
      const next = RoutineProposalSchema.parse({ ...input, digest: 'c'.repeat(64), expiresAt: ahead(15) });
      proposals.set(input.proposalId, { proposal: next, state: 'pending' });
      if (editLose) { editLose = false; return fail('runtime_unavailable'); }
      return next;
    },
    routinesFiltered: async ({ activeOnly = false, cursor, limit = 16 }) => page([...routines.values()].filter(r => !activeOnly || r.status === 'active'), cursor, limit),
    occurrences: async ({ routineId, cursor, limit = 16 }) => page(occurrences.get(routineId) ?? [], cursor, limit),
    occurrence: async raw => {
      const input = OccurrenceGetInputSchema.parse(raw);
      const saved = runNowOccurrences.get(input.occurrenceId)
        ?? [...occurrences.values()].flat().find(o => o.occurrenceId === input.occurrenceId && o.routineId === input.routineId);
      if (!saved || saved.routineId !== input.routineId) return fail('not_found');
      // A reserved run_now run admits on the second read back, so 打开对应任务 can be tried.
      const admitted = saved.status === 'reserved' && runNowReads.has(input.occurrenceId);
      runNowReads.add(input.occurrenceId);
      const occurrence = admitted
        ? OccurrenceSchema.parse({
          ...saved, status: 'admitted',
          taskId: saved.taskId ?? (runNowTaskId ??= task('按今天的保存清单整理阅读摘要，标出值得细读的两篇。', 'completed',
            '已按今天的文章完成摘要：本地优先软件一篇、桌面应用安全一篇。').task.taskId),
        })
        : saved;
      runNowOccurrences.set(occurrence.occurrenceId, occurrence);
      return OccurrenceGetValueSchema.parse({ conversationId: input.conversationId, occurrence });
    },
    runNowRequests: {
      capture: async raw => {
        const input = RunNowInputSchema.parse(raw);
        if (runNowMode === 'full') throw new Error('run_now_not_attempted');
        const kept = runNowLedger.get(input.routineId);
        if (kept && !sameRunNowInput(kept.entry.input, input)) throw new Error('run_now_conflict');
        if (!kept) runNowKept(input);
        if (runNowLoseNext) { runNowLoseNext = false; throw new Error('runtime_unavailable'); }
        return runNowLedger.get(input.routineId)!.ack;
      },
      summaries: async () => RunNowSummariesSchema.parse([...runNowLedger.values()].map(kept => kept.entry)),
      read: async raw => {
        const input = RunNowInputSchema.parse(raw);
        const kept = runNowLedger.get(input.routineId);
        if (!kept || !sameRunNowInput(kept.entry.input, input)) return fail('not_found');
        return kept.entry;
      },
      reconcile: async raw => runNowCompare(RunNowInputSchema.parse(raw)),
      retry: async raw => {
        const input = RunNowInputSchema.parse(raw);
        const kept = runNowCompare(input);
        if (kept.disposition === 'accepted') return kept;
        const ack = runNowKept(input);
        return RunNowComparisonSchema.parse({ input, disposition: 'accepted', acknowledgement: ack });
      },
      acknowledge: async raw => {
        const proof = RunNowComparisonSchema.parse(raw);
        const kept = runNowLedger.get(proof.input.routineId);
        if (proof.disposition !== 'accepted' || !kept || !sameRunNowInput(kept.entry.input, proof.input)
          || kept.ack.occurrenceId !== proof.acknowledgement.occurrenceId) throw new Error('run_now_conflict');
        runNowLedger.delete(proof.input.routineId);
      },
      release: async raw => {
        const input = RunNowInputSchema.parse(raw);
        const kept = runNowLedger.get(input.routineId);
        if (!kept || !sameRunNowInput(kept.entry.input, input)) throw new Error('run_now_conflict');
        runNowLedger.delete(input.routineId);
      },
      legacyAck: () => fail('run_now_conflict'),
    },
    pause: control('paused'),
    resume: control('active'),
    end: control('ended'),
  };
  return { proactive, tasks, results };
}
