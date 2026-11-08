import {
  activity, ActivityEventSchema, AdmissionSchema, ask, conversations as conversationsContract, SnapshotSchema, SubmissionSchema,
  type ConversationMetadata, type Handlers, type Submission, type TranscriptItem, type TranscriptPage, type Turn,
} from '@wivyn/accord';
import { ASK_TOOL, TASK_TOOL, VineError } from '@wivyn/accord';
import * as sample from './specimen-data';

// Output longer than one screen, to try 显示其余.
const longLog = { ...sample.tools.bashTruncated, callId: 'call_log', truncated: false,
  output: Array.from({ length: 60 }, (_, index) => `${(0xa1b2c3d + index * 7919).toString(16).slice(0, 7)} 第 ${60 - index} 次提交：整理阅读笔记`).join('\n') };

type Stream = { conversationId: string; seq: number; generation: string };
// The preview's own turn model; `snapshotOf` projects it into Transcript v2 the way Heartwood would.
type Outcome = { status: 'pending'; live?: string } | { status: 'answered'; answer: string } | { status: 'failed' } | { status: 'cancelled'; partial: string };
// `ask` puts an ask_owner card in the turn, open until it has an answer; `work` puts reasoning and tool items before
// the answer, as Heartwood projects them (seq and requestId are filled in by `snapshotOf`).
type Work = TranscriptItem[];
type PreviewTurn = { requestId: string; message: string; images?: number; outcome: Outcome; ask?: { callId: string; answer: string | null }; work?: Work };
const ASK = {
  question: '要不要顺手删掉 summary.ts 里没用到的导入？', detail: '第 3 行的 formatDate 没有被用到，删掉不影响行为。',
  options: [{ label: '删掉', description: '和这次修复放在同一个提交里' }, { label: '先不动', description: '只修字数统计' }], allowText: true,
};

function snapshotOf(turns: PreviewTurn[], page: TranscriptPage = {}) {
  const items: TranscriptItem[] = [];
  const seq = () => items.length;
  for (const { requestId, message, images, outcome, ask, work = [] } of turns) {
    items.push({ seq: seq(), type: 'message', role: 'owner', requestId, live: false, text: message, ...(images ? { images } : {}) });
    for (const step of work) items.push({ ...step, seq: seq(), requestId });
    // An ask is an ordinary ask_owner tool call; Pergola's ask Vine shows it as a card.
    if (ask) items.push({ seq: seq(), type: 'tool', requestId, live: ask.answer === null, callId: ask.callId, name: ASK_TOOL, arguments: ASK,
      status: ask.answer === null ? 'running' : 'done', output: ask.answer === null ? '' : `The owner answered: ${ask.answer}`, truncated: false,
      details: ask.answer === null ? null : { answer: ask.answer }, contentType: 'text' });
    if (outcome.status === 'pending' && outcome.live) items.push({ seq: seq(), type: 'message', role: 'wivyn', requestId, live: true, text: outcome.live });
    if (outcome.status === 'answered' && outcome.answer) items.push({ seq: seq(), type: 'message', role: 'wivyn', requestId, live: false, text: outcome.answer });
    if (outcome.status === 'cancelled' && outcome.partial) items.push({ seq: seq(), type: 'partial', requestId, live: false, text: outcome.partial });
    if (outcome.status === 'failed') items.push({ seq: seq(), type: 'error', requestId, live: false, code: 'provider_failed' });
  }
  const end = Math.min(page.before ?? items.length, items.length);
  const start = Math.max(0, end - (page.limit ?? 100));
  return {
    turns: turns.map(({ requestId, message, outcome }): Turn => ({ requestId, message, status: outcome.status })),
    items: items.slice(start, end), page: { before: start > 0 ? start : null },
  };
}
const requestId = (index: number) => SubmissionSchema.shape.requestId.parse(`10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);

// ?transcript=task: Wivyn starts two subagents. Each has a child conversation the task card reads; the general one
// works until the conversation has been read 24 times, about six seconds, then both have answered.
const SUBAGENTS = { explore: '20000000-0000-4000-8000-000000000001', general: '20000000-0000-4000-8000-000000000002' } as const;
const TASKS = {
  explore: { kind: 'explore', description: '找出字数在哪里统计', prompt: '在 notes 仓库里找出字数是在哪里统计的，以及摘要怎么用它。报告文件路径和行号。' },
  general: { kind: 'general', description: '修好空行计数并跑测试', prompt: 'src/words.ts 的 countWords 把空行也算成一个字。让空行和多余空白不计数，再跑 pnpm test -- words，报告改了什么、测试结果。' },
} as const;
const ANSWERS = {
  explore: '字数在 `src/words.ts:2` 的 `countWords` 里统计：按换行切分后直接取长度，所以空行也算一个。\n\n`src/summary.ts:14` 用它把摘要截到 `LIMIT`（200）。',
  general: '改了 `src/words.ts`：按空白切分并去掉空串，空行不再计数。`pnpm test -- words` 的 3 个用例都通过。',
};
const taskCall = (kind: keyof typeof SUBAGENTS, running: boolean): TranscriptItem => ({
  seq: 0, type: 'tool', requestId: null, live: running, callId: `call_task_${kind}`, name: TASK_TOOL, arguments: TASKS[kind],
  status: running ? 'running' : 'done', output: running ? '' : ANSWERS[kind], truncated: false, details: { conversationId: SUBAGENTS[kind], kind }, contentType: 'text',
});
const subagentSteps = (running: boolean): Record<keyof typeof SUBAGENTS, Work> => ({
  explore: [
    { type: 'reasoning', seq: 0, requestId: null, live: false, text: '先按名字找统计字数的函数，再看谁调用它。' },
    { ...sample.tools.json, callId: 'call_find', name: 'find', contentType: 'search', arguments: { pattern: '*.ts' }, output: 'src/summary.ts\nsrc/words.test.ts\nsrc/words.ts', details: { matches: 3 } },
    { ...sample.tools.json, callId: 'call_grep', name: 'grep', contentType: 'search', arguments: { pattern: 'countWords' }, output: 'src/summary.ts:14: if (countWords(text) > LIMIT) {\nsrc/words.ts:2: export function countWords(text: string) {', details: { matches: 2 } },
    { ...sample.tools.readDone, callId: 'call_child_read' },
  ],
  general: [
    { ...sample.tools.readDone, callId: 'call_general_read' },
    { ...sample.tools.edit, callId: 'call_general_edit' },
    { ...sample.tools.bashDone, callId: 'call_general_test', live: running, status: running ? 'running' : 'done', output: running ? '▶ countWords\n  ✔ 普通文字 (0.4ms)' : sample.tools.bashDone.output, details: running ? null : { exitCode: 0 } },
  ],
});
const answer = (index: number) => [
  `第 ${index + 1} 条阅读笔记可以归到「方法与实践」里。先记下作者要解决的问题，再留下你自己的判断。`,
  '今天值得继续追问的是：这个方法在什么条件下成立？下一次阅读时，可以带着这个问题比较不同的答案。',
  '这些内容可以**直接选择和复制**。',
].join('\n\n');

export function transcriptPreview(params: URLSearchParams, conversations: ConversationMetadata[]) {
  const scenario = params.get('transcript');
  const activityScenario = params.get('activity');
  const reads = new Map<string, number>();
  const streams = new Map<string, Stream>();
  let disrupted = false;
  // Sent messages. ?send=lose loses the first reply before the message is saved, so the composer offers a resend
  // with the same request ID; ?send=offline refuses, as when the model is not configured.
  const sent = new Map<string, Submission[]>();
  let sendScenario = params.get('send');
  // ?send=stall keeps every sent message generating: a partial accumulates and the turn only
  // settles when stopped or after STALL_MS, so the composer's stop button can be tried.
  const PARTIAL = '这一段是停止前已经生成的部分回答。停止不会撤回你已保存的消息，这部分文本会保留在转写里。';
  const STALL_MS = 8_000;
  const overrides = new Map<string, Outcome>();
  let asked: string | null = null;
  const stalled = new Map<string, Submission>();
  // Every other sent message streams its answer over a few seconds as a live item, then reads back saved.
  const STREAM = [
    '## 收到，先说结论', '', '这段笔记可以分成三部分：', '', '1. **问题**：作者想解决什么', '2. **方法**：用了哪些步骤', '3. **判断**：你自己的看法', '',
    '整理时可以用这个模板（也存在 `notes/template.ts`）：', '', '```ts', 'type Note = { question: string; method: string[]; verdict: string };', '```', '', '下次阅读时，带着「这个方法在什么条件下成立」去比较。',
  ].join('\n');
  const STREAM_MS = 4_000;
  const sentAt = new Map<string, number>();
  const streamed = (id: string): Outcome => {
    const shown = Math.floor(STREAM.length * Math.min(1, (Date.now() - (sentAt.get(id) ?? 0)) / STREAM_MS));
    return shown < STREAM.length ? { status: 'pending', live: STREAM.slice(0, shown) } : { status: 'answered', answer: STREAM };
  };
  const activityVine: Handlers<typeof activity> = {
    attach: async ({ conversationId }) => {
      if (params.get('engine') === 'down') throw new Error('runtime_unavailable');
      if (scenario === 'delayed') await new Promise(resolve => setTimeout(resolve, 800));
      const streamId = crypto.randomUUID();
      streams.set(streamId, { conversationId, seq: 0, generation: crypto.randomUUID() });
      return { streamId };
    },
    poll: async ({ streamId }) => {
      const stream = streams.get(streamId);
      if (!stream) throw new VineError('unknown_stream');
      if (activityScenario === 'reconnect' && stream.seq >= 3 && !disrupted) {
        disrupted = true;
        throw new VineError('runtime_unavailable');
      }
      stream.seq += 1;
      const live = activityScenario === 'live' || activityScenario === 'reconnect';
      const toolCount = live ? Math.min(3, Math.ceil(stream.seq / 4)) : 3;
      const tools = ['read', 'bash', 'web_fetch'].slice(0, toolCount).map((name, index) => ({ id: String(index + 1).padStart(32, '0'), name, status: live && index === toolCount - 1 ? 'running' : 'completed' }));
      const projection = {
        status: live ? 'tools' : 'idle', tools, requests: [], windowed: activityScenario === 'windowed',
        provisional: live ? { text: Array.from({ length: Math.min(12, Math.ceil(stream.seq / 4)) }, (_, index) => `正在整理第 ${index + 1} 个要点。这里是临时生成的内容，保存完成前仍可能变化。`).join('\n\n'), truncated: false } : null,
      };
      return [ActivityEventSchema.parse({ schemaVersion: 1, conversationId: stream.conversationId, streamId, seq: stream.seq, snapshotGeneration: stream.generation, kind: stream.seq === 1 ? 'snapshot' : 'update', projection })];
    },
    detach: async ({ streamId }) => { streams.delete(streamId); return null; },
  };
  let taskRunning = true;
  const subagent = (id: string) => {
    const kind = (Object.keys(SUBAGENTS) as (keyof typeof SUBAGENTS)[]).find(key => SUBAGENTS[key] === id);
    if (!kind) return null;
    const running = kind === 'general' && taskRunning;
    const turn: PreviewTurn = { requestId: requestId(90), message: TASKS[kind].prompt, work: subagentSteps(running)[kind], outcome: running ? { status: 'pending' } : { status: 'answered', answer: ANSWERS[kind] } };
    return SnapshotSchema.parse({ schemaVersion: 2, conversationId: id, ...snapshotOf([turn]), progress: { durable: false, observedAt: new Date().toISOString(), agent: 'ready', state: running ? 'working' : 'idle' } });
  };
  const snapshot = async (id: string, page?: TranscriptPage) => {
    if (params.get('engine') === 'down') throw new VineError('runtime_unavailable');
    const child = subagent(id);
    if (child) return child;
    const count = (reads.get(id) ?? 0) + 1;
    reads.set(id, count);
    if (scenario === 'delayed') await new Promise(resolve => setTimeout(resolve, 900));
    if (scenario === 'error' || scenario === 'refresh-error' && count > 2) throw new VineError('runtime_unavailable');
    const length = scenario === 'empty' ? 0 : scenario === 'history' ? 80 : scenario === 'long' || scenario === 'delayed' || scenario === 'refresh-error' ? 18 : scenario === 'updates' ? Math.min(40, 18 + count) : 3;
    const requests: PreviewTurn[] = Array.from({ length }, (_, index) => ({ requestId: requestId(index), message: `阅读笔记 ${index + 1}。请帮我梳理这段内容，并保留之后继续讨论的问题。`, outcome: { status: 'answered', answer: answer(index) } }));
    // ?transcript=ask: Wivyn waits on an ask_owner card; answering it finishes the turn.
    if (scenario === 'ask') requests.push({ requestId: requestId(60), message: '摘要脚本把空行也算进字数了，帮我修一下。', ask: { callId: 'call_ask', answer: asked },
      outcome: asked === null ? { status: 'pending' } : { status: 'answered', answer: `好的，按「${asked}」处理：字数统计已经修好。` } });
    // ?transcript=work: a finished turn with every content kind, then a command that runs for six reads, its
    // output growing on each poll, before the turn is answered.
    if (scenario === 'work') {
      requests.push({ requestId: requestId(50), message: sample.ownerText, work: [sample.reasoning.done, sample.tools.todo, sample.tools.readDone, sample.tools.edit, longLog, sample.tools.json, sample.tools.editError],
        outcome: { status: 'answered', answer: '空行不再计数了，测试全部通过。' } });
      const running = count < 7;
      const output = Array.from({ length: Math.min(count * 6, 40) }, (_, index) => `  ✔ 第 ${index + 1} 个用例 (0.${index % 10}ms)`).join('\n');
      requests.push({ requestId: requestId(51), message: '再把整个测试套件跑一遍。', outcome: running ? { status: 'pending' } : { status: 'answered', answer: '整个测试套件都通过了。' },
        work: [{ type: 'reasoning', seq: 0, requestId: null, live: false, text: '先跑全部测试，看有没有别处依赖旧的计数方式。' },
          { ...sample.tools.bashDone, callId: 'call_suite', live: running, status: running ? 'running' : 'done', arguments: { command: 'pnpm test' }, output, details: running ? null : { exitCode: 0 } }] });
    }
    if (scenario === 'task') {
      taskRunning = count < 24;
      requests.push({ requestId: requestId(52), message: sample.ownerText, outcome: taskRunning ? { status: 'pending' } : { status: 'answered', answer: '空行不再计数了：`countWords` 改成按空白切分，字数测试全部通过。' },
        work: [{ type: 'reasoning', seq: 0, requestId: null, live: false, text: '一个子 agent 去找统计字数的代码，另一个直接修并跑测试。' }, taskCall('explore', false), taskCall('general', taskRunning)] });
    }
    // ?transcript=processes: Wivyn starts the dev server in the background, checks the page and reads the server's log.
    if (scenario === 'processes') requests.push({ requestId: requestId(54), message: '把开发服务器跑起来，看看摘要页还正常吗。', outcome: { status: 'answered', answer: '开发服务器在后台跑着（http://localhost:5173/），摘要页正常，改动后热更新也生效了。' },
      work: [sample.processTools.start, { ...sample.tools.bashDone, callId: 'call_curl', arguments: { command: 'curl -s localhost:5173/summary | head -3' }, output: '<!doctype html>\n<html lang="zh">\n<title>摘要</title>' }, sample.processTools.read] });
    // ?transcript=plan: a planning turn that looked around and handed in a plan; 执行 starts it.
    if (scenario === 'plan') requests.push({ requestId: requestId(53), message: sample.ownerText, outcome: { status: 'answered', answer: '' },
      work: [{ type: 'reasoning', seq: 0, requestId: null, live: false, text: '先只看不改：读一下 countWords 和它的测试，再写计划。' }, sample.tools.readDone, sample.tools.plan] });
    if (scenario === 'states') {
      requests.push({ requestId: requestId(70), message: '这一条已经保存，正在等待回答。', outcome: { status: 'pending' } });
      requests.push({ requestId: requestId(71), message: '这一条消息已保存，但回答失败了。', outcome: { status: 'failed' } });
    }
    requests.push(...(sent.get(id) ?? []).map((input): PreviewTurn => ({ requestId: input.requestId, message: input.message, ...(input.images ? { images: input.images.length } : {}), outcome: overrides.get(input.requestId) ?? (stalled.has(input.requestId) ? { status: 'pending' as const } : streamed(input.requestId)) })));
    const settled = requests.map(request => { const outcome = overrides.get(request.requestId); return outcome ? { ...request, outcome } : request; });
    const working = settled.some(request => request.outcome.status === 'pending');
    return SnapshotSchema.parse({ schemaVersion: 2, conversationId: id, ...snapshotOf(settled, page), progress: { durable: false, observedAt: new Date().toISOString(), agent: params.get('agent') ?? 'ready', state: working ? (params.get('agent') === 'not_configured' ? 'awaiting_configuration' : 'working') : params.get('agent') === 'not_configured' ? 'awaiting_configuration' : 'idle' } });
  };
  const submit = async (raw: unknown) => {
    const input = SubmissionSchema.parse(raw);
    await new Promise(resolve => setTimeout(resolve, 600));
    if (params.get('engine') === 'down') throw new VineError('runtime_unavailable');
    if (sendScenario === 'offline') { sendScenario = null; throw new VineError('agent_not_configured'); }
    if (sendScenario === 'lose') { sendScenario = null; throw new VineError('runtime_unavailable'); }
    if ((sent.get(input.conversationId) ?? []).some(item => item.requestId === input.requestId)) return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
    sent.set(input.conversationId, [...(sent.get(input.conversationId) ?? []), input]);
    sentAt.set(input.requestId, Date.now());
    if (sendScenario === 'stall') {
      stalled.set(input.requestId, input);
      setTimeout(() => { if (stalled.delete(input.requestId)) overrides.set(input.requestId, { status: 'answered', answer: '收到。这是预览里的示例回答。' }); }, STALL_MS);
    }
    return AdmissionSchema.parse({ schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true });
  };
  const cancelOutcome = async (input: { conversationId: string; requestId: string }): Promise<{ status: Turn['status'] }> => {
    await new Promise(resolve => setTimeout(resolve, 400)); // the engine resolves the abort once nothing is outstanding
    if (stalled.delete(input.requestId)) {
      overrides.set(input.requestId, { status: 'cancelled', partial: PARTIAL });
      return { status: 'cancelled' };
    }
    if (scenario === 'states' && input.requestId === requestId(70)) {
      overrides.set(input.requestId, { status: 'cancelled', partial: PARTIAL });
      return { status: 'cancelled' };
    }
    const streaming = sentAt.has(input.requestId) && !overrides.has(input.requestId) ? streamed(input.requestId) : null;
    if (streaming?.status === 'pending') {
      overrides.set(input.requestId, { status: 'cancelled', partial: streaming.live ?? '' });
      return { status: 'cancelled' };
    }
    const settled = overrides.get(input.requestId);
    if (settled) return settled.status === 'cancelled' ? { status: 'cancelled' } : { status: settled.status };
    if ((sent.get(input.conversationId) ?? []).some(item => item.requestId === input.requestId)) return { status: 'answered' };
    throw new VineError('unknown_request');
  };
  const askVine: Handlers<typeof ask> = {
    answer: async input => {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (scenario !== 'ask' || input.callId !== 'call_ask') throw new VineError('unknown_ask');
      if (asked !== null && asked !== input.answer) throw new VineError('answer_conflict');
      asked = input.answer;
      return { callId: input.callId, answer: input.answer };
    },
  };
  const transcript: Pick<Handlers<typeof conversationsContract>, 'snapshot' | 'submit' | 'cancel'> = {
    snapshot: ({ conversationId, page }) => snapshot(conversationId, page),
    submit,
    cancel: async input => ({ requestId: input.requestId, outcome: await cancelOutcome(input) }),
  };
  return { activity: activityVine, ask: askVine, transcript };
}
