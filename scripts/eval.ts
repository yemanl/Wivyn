/**
 * The coding evaluation (WIVYN-57, docs/EVALS.md). Each task in `evals/coding` removes one finished issue's
 * implementation at a pinned commit and hides its tests. Wivyn gets the issue as one message in a fresh export of that
 * tree, through the real Runtime, the built-in Modules and a real model; then the hidden tests decide.
 *
 *   WIVYN_MODEL_ENABLED=1 WIVYN_MODEL_BASE_URL=… WIVYN_MODEL_ID=… WIVYN_MODEL_API_KEY=… [WIVYN_MODEL_API=…] \
 *     pnpm eval [--task a,b] [--api <protocol>] [--repeat 2] [--timeout 20] [--off memory] [--keep]
 *
 * `--off` leaves modules out of every run, to compare Wivyn with and without them; the
 * title module is always left out, so every model request counted is the task's. Results go to the ignored `.evals/<time>/`. Model requests and tokens are counted by a loopback proxy in front of the
 * provider, so the evaluation measures Wivyn from the outside and needs no hook inside it.
 */
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { SubmissionSchema, TRANSCRIPT_LIMITS, type ProviderApi, type TranscriptItem, type Turn } from '@wivyn/protocol';
import { openCore, type TestCore } from '../apps/core/src/testing/core.js';
import { collectTaskMetrics, isMeteredRequest, parseEvalModelEnv, usageOf, validateOffModules } from '../apps/core/src/testing/eval.js';
import { check, INSTRUCTIONS, loadTasks, prepareProject, repository, type Task } from './eval-tasks.js';


type Usage = { requests: number; inputTokens: number | null; outputTokens: number | null };
type EvalResult = Usage & {
  task: string; issue: string; repetition: number; model: string; api: ProviderApi; off: string[]; passed: boolean;
  status: Turn['status'] | 'timeout'; toolCalls: number; taskCalls: number; subagentToolCalls: number; seconds: number;
};

const { values } = parseArgs({ options: {
  task: { type: 'string' }, api: { type: 'string' }, repeat: { type: 'string', default: '1' }, timeout: { type: 'string', default: '20' }, off: { type: 'string' }, keep: { type: 'boolean', default: false }, preflight: {type:'boolean',default:false},
} });
const off = validateOffModules(values.off);
const model = parseEvalModelEnv(process.env, values.api);

// Nothing the agent runs inherits provider/channel env, and nothing it tests touches the owner's home.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('WIVYN_MODEL_') || ['WIVYN_CHANNEL', 'WIVYN_DATA_DIRECTORY', 'WIVYN_WEB_API_KEY', 'WIVYN_OFF'].includes(key)) {
    delete process.env[key];
  }
}
const scratch = await mkdtemp(join(tmpdir(), 'wivyn-eval-'));
process.env.WIVYN_HOME = join(scratch, 'tests-home');

const tasks = await loadTasks(values.task?.split(',').filter(Boolean));
const repeat = Number(values.repeat);
const timeoutMs = Number(values.timeout) * 60_000;
if (!Number.isInteger(repeat) || repeat < 1 || !(timeoutMs > 0)) throw new Error('--repeat must be a positive integer and --timeout a positive number of minutes');

const output = join(repository, '.evals', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const meter = await openMeter(model.baseUrl, model.api);
const results: EvalResult[] = [];
let preflight:unknown=null;
try {
  if(values.preflight){
    const before=meter.usage(),started=Date.now();
    let models!:import('../apps/core/src/modules/models/index.js').ModelsApi;
    const {defineModule}=await import('../apps/core/src/runtime/module.js');
    const probe=await openCore(join(scratch,'preflight'),{off:['title'],env:{WIVYN_MODEL_ENABLED:'1',WIVYN_MODEL_API:model.api,WIVYN_MODEL_BASE_URL:meter.baseUrl,WIVYN_MODEL_ID:model.id,WIVYN_MODEL_API_KEY:model.key},extra:[defineModule(ctx=>({name:'fixture-eval-preflight',start(){models=ctx.use('models');}}))]});
    try{await models.complete({system:'Reply with OK.',input:'Synthetic availability probe.',maxTokens:16,timeoutMs:30000,signal:new AbortController().signal});preflight={ok:true,elapsedMs:Date.now()-started,usage:meter.since(before)};}
    catch{preflight={ok:false,elapsedMs:Date.now()-started,blocked:meter.blocked(),usage:meter.since(before)};}
    finally{await probe.close();}
  }
  outer: for (let repetition = 1; repetition <= repeat; repetition++) {
    for (const task of tasks) {
      if(meter.blocked()||(preflight as {ok?:boolean}|null)?.ok===false)break outer;
      const result = await runTask(task, repetition);
      results.push(result);
      await appendFile(join(output, 'results.jsonl'), `${JSON.stringify(result)}\n`);
      console.log(`${result.passed ? 'pass' : 'FAIL'}  ${task.name.padEnd(20)} ${result.status.padEnd(9)} ${String(result.requests).padStart(3)} requests  ${String(result.toolCalls).padStart(3)} tools  ${result.seconds.toFixed(0).padStart(5)} s`);
    }
  }
  const summary = {...summarize(results),preflight,providerBlocked:meter.blocked()};
  await writeFile(join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${summary.passed}/${summary.runs} passed · ${summary.requests} requests · ${summary.toolCalls} tool calls · ${summary.minutes.toFixed(1)} min · tokens in ${summary.inputTokens ?? '?'} / out ${summary.outputTokens ?? '?'}\n${output}`);
} finally {
  await meter.close();
  if (!values.keep) await rm(scratch, { recursive: true, force: true });
}



async function runTask(task: Task, repetition: number): Promise<EvalResult> {
  const root = await mkdtemp(join(scratch, `${task.name}-`));
  const project = join(root, 'project');
  await prepareProject(task, project);
  const before = meter.usage();
  const started = Date.now();
  const core = await openCore(join(root, 'wivyn'), {
    off,
    env: {
      WIVYN_MODEL_ENABLED: '1',
      WIVYN_MODEL_API: model.api,
      WIVYN_MODEL_BASE_URL: meter.baseUrl,
      WIVYN_MODEL_ID: model.id,
      WIVYN_MODEL_API_KEY: model.key,
    },
  });
  let status: EvalResult['status'];
  let items: TranscriptItem[] = [];
  let taskMetrics = { taskCalls: 0, subagentToolCalls: 0 };
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const requestId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: task.prompt + INSTRUCTIONS }));
    status = await finish(core, conversationId, requestId);
    items = await transcript(core, conversationId);
    taskMetrics = await collectTaskMetrics(items, childId => transcript(core, childId));
  } finally { await core.close(); }
  const seconds = (Date.now() - started) / 1000;
  const usage = meter.since(before);
  const answer = items.flatMap(item => item.type === 'message' && item.role === 'wivyn' ? [item.text] : []).join('\n\n');
  await writeFile(join(output, `${task.name}-${repetition}.answer.md`), answer);
  const passed = await check(task, project, join(output, `${task.name}-${repetition}.check.log`));
  const rootToolCalls = items.filter(item => item.type === 'tool').length;
  return {
    task: task.name,
    issue: task.issue,
    repetition,
    model: model.id,
    api: model.api,
    off,
    passed,
    status,
    toolCalls: rootToolCalls + taskMetrics.subagentToolCalls,
    taskCalls: taskMetrics.taskCalls,
    subagentToolCalls: taskMetrics.subagentToolCalls,
    seconds,
    ...usage,
  };
}


/** The turn's settled status; one still working after the timeout is cancelled. */
async function finish(core: TestCore, conversationId: string, requestId: string): Promise<EvalResult['status']> {
  const status = async () => (await core.conversations.snapshot({ conversationId, page: { limit: 0 } })).turns.find(turn => turn.requestId === requestId)?.status ?? 'pending';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if(meter.blocked()){await core.conversations.cancel({conversationId,requestId});return 'failed';}
    const current = await status();
    if (current !== 'pending') return current;
    await pause(2000);
  }
  await core.conversations.cancel({ conversationId, requestId });
  for (let i = 0; i < 60 && await status() === 'pending'; i++) await pause(1000);
  return 'timeout';
}

/** Every transcript item, oldest first. */
async function transcript(core: TestCore, conversationId: string) {
  const pages: TranscriptItem[][] = [];
  let before: number | undefined;
  do {
    const snapshot = await core.conversations.snapshot({ conversationId, page: { limit: TRANSCRIPT_LIMITS.maxPage, ...before === undefined ? {} : { before } } });
    pages.unshift(snapshot.items);
    before = snapshot.page.before ?? undefined;
  } while (before !== undefined);
  return pages.flat();
}


/**
 * A loopback proxy in front of the provider. It counts model requests and reads the token usage that any supported
 * protocol reports, streamed or not.
 */
async function openMeter(target: URL, api: ProviderApi) {
  const total = { requests: 0, inputTokens: 0, outputTokens: 0, reportedRequests:0 };
  let blocked:number|null=null;
  const server = createServer(async (request, response) => {
    try {
      const body = await readBody(request);
      if(blocked){response.writeHead(blocked);response.end('{}');return;}
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) headers.set(name, value);
      }
      const upstream = await fetch(new URL(request.url ?? '/', target.origin), { method: request.method ?? 'GET', headers, ...body.length ? { body } : {} });
      if([402,403,429].includes(upstream.status))blocked=upstream.status;
      const completion = isMeteredRequest(request.method, request.url, api);
      if (completion) total.requests++;
      response.writeHead(upstream.status, Object.fromEntries([...upstream.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(name))));
      let text = '';
      const decoder = new TextDecoder();
      if (upstream.body) for await (const part of upstream.body) { response.write(part); if (completion) text += decoder.decode(part, { stream: true }); }
      response.end();
      if(/insufficient_quota|quota_exceeded|resource_exhausted/i.test(text))blocked=upstream.status;
      const usage = completion ? usageOf(text, api) : undefined;
      if (usage) { total.reportedRequests++; total.inputTokens += usage.inputTokens; total.outputTokens += usage.outputTokens; }
    } catch {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The meter has no port.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}${target.pathname.replace(/\/$/, '')}`,
    blocked:()=>blocked,
    usage: () => ({ ...total }),
    since: (start: typeof total): Usage => ({
      requests: total.requests - start.requests,
      inputTokens: total.reportedRequests-start.reportedRequests===total.requests-start.requests ? total.inputTokens - start.inputTokens : null,
      outputTokens: total.reportedRequests-start.reportedRequests===total.requests-start.requests ? total.outputTokens - start.outputTokens : null,
    }),
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

function summarize(list: EvalResult[]) {
  const sum = (pick: (result: EvalResult) => number | null) => list.some(result => pick(result) === null) ? null : list.reduce((total, result) => total + pick(result)!, 0);
  return {
    model: model.id, api: model.api, off, runs: list.length, passed: list.filter(result => result.passed).length,
    requests: sum(result => result.requests)!, toolCalls: sum(result => result.toolCalls)!,
    taskCalls: sum(result => result.taskCalls)!, subagentToolCalls: sum(result => result.subagentToolCalls)!,
    minutes: sum(result => result.seconds)! / 60,
    inputTokens: sum(result => result.inputTokens), outputTokens: sum(result => result.outputTokens),
    tasks: Object.fromEntries(tasks.map(task => [task.name, list.filter(result => result.task === task.name).map(result => result.passed)])),
  };
}

async function readBody(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
}



