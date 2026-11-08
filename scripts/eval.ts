/**
 * The coding evaluation (WIVYN-57, docs/EVALS.md). Each task in `evals/coding` removes one finished issue's
 * implementation at a pinned commit and hides its tests. Wivyn gets the issue as one message in a fresh export of that
 * tree, through the real Trellis, the built-in Vines and a real model; then the hidden tests decide.
 *
 *   WIVYN_MODEL_ENABLED=1 WIVYN_MODEL_BASE_URL=… WIVYN_MODEL_ID=… WIVYN_MODEL_API_KEY=… \
 *     pnpm eval [--task a,b] [--repeat 2] [--timeout 20] [--off hiraeth,vesper] [--keep]
 *
 * `--off` switches Vines off for every run, as `~/.wivyn/vines.json` would, to compare Wivyn with and without them; the
 * title Vine is always off, so every model request counted is the task's. Results go to the ignored `.evals/<time>/`. Model requests and tokens are counted by a loopback proxy in front of the
 * provider, so the evaluation measures Wivyn from the outside and needs no hook inside it.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SubmissionSchema, TRANSCRIPT_LIMITS, type TranscriptItem, type Turn } from '@wivyn/accord';
import { openHeartwood, type TestHeartwood } from '../apps/heartwood/src/fixtures/heartwood.js';

const repository = fileURLToPath(new URL('..', import.meta.url));
const TASKS = join(repository, 'evals', 'coding');
const INSTRUCTIONS = '\n\n这是一次评测：不要询问 owner，需要决定的地方自己决定。做完后用一两句话说明你改了什么。';

type Task = { name: string; patch: string; issue: string; start: string; tests: string[]; prompt: string };

type Usage = { requests: number; inputTokens: number | null; outputTokens: number | null };
type EvalResult = Usage & {
  task: string; issue: string; repetition: number; model: string; off: string[]; passed: boolean;
  status: Turn['status'] | 'timeout'; toolCalls: number; seconds: number;
};

const { values } = parseArgs({ options: {
  task: { type: 'string' }, repeat: { type: 'string', default: '1' }, timeout: { type: 'string', default: '20' }, off: { type: 'string' }, keep: { type: 'boolean', default: false },
} });
const off = [...new Set(['title', ...values.off?.split(',').filter(Boolean) ?? []])];

const model = modelFromEnvironment();
// Nothing the agent runs inherits the key, and nothing it tests touches the owner's home.
for (const key of Object.keys(process.env)) if (key.startsWith('WIVYN_MODEL_')) delete process.env[key];
const scratch = await mkdtemp(join(tmpdir(), 'wivyn-eval-'));
process.env.WIVYN_HOME = join(scratch, 'tests-home');

const tasks = await loadTasks(values.task?.split(',').filter(Boolean));
const repeat = Number(values.repeat);
const timeoutMs = Number(values.timeout) * 60_000;
if (!Number.isInteger(repeat) || repeat < 1 || !(timeoutMs > 0)) throw new Error('--repeat must be a positive integer and --timeout a positive number of minutes');

const output = join(repository, '.evals', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const meter = await openMeter(model.baseUrl);
const results: EvalResult[] = [];
try {
  for (let repetition = 1; repetition <= repeat; repetition++) {
    for (const task of tasks) {
      const result = await runTask(task, repetition);
      results.push(result);
      await appendFile(join(output, 'results.jsonl'), `${JSON.stringify(result)}\n`);
      console.log(`${result.passed ? 'pass' : 'FAIL'}  ${task.name.padEnd(20)} ${result.status.padEnd(9)} ${String(result.requests).padStart(3)} requests  ${String(result.toolCalls).padStart(3)} tools  ${result.seconds.toFixed(0).padStart(5)} s`);
    }
  }
  const summary = summarize(results);
  await writeFile(join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${summary.passed}/${summary.runs} passed · ${summary.requests} requests · ${summary.toolCalls} tool calls · ${summary.minutes.toFixed(1)} min · tokens in ${summary.inputTokens ?? '?'} / out ${summary.outputTokens ?? '?'}\n${output}`);
} finally {
  await meter.close();
  if (!values.keep) await rm(scratch, { recursive: true, force: true });
}

function modelFromEnvironment() {
  const { WIVYN_MODEL_BASE_URL: base, WIVYN_MODEL_ID: id, WIVYN_MODEL_API_KEY: key } = process.env;
  if (!base || !id || !key) throw new Error('Set WIVYN_MODEL_BASE_URL, WIVYN_MODEL_ID and WIVYN_MODEL_API_KEY (an OpenAI-compatible endpoint) to run the evaluation.');
  return { baseUrl: new URL(base), id, key };
}

async function loadTasks(names?: string[]): Promise<Task[]> {
  const all = (await readdir(TASKS, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const unknown = names?.filter(name => !all.includes(name)) ?? [];
  if (unknown.length) throw new Error(`Unknown tasks: ${unknown.join(', ')}`);
  return Promise.all((names ?? all).map(async name => taskOf(name, JSON.parse(await readFile(join(TASKS, name, 'task.json'), 'utf8')))));
}

/** `evals/coding/<name>/task.json`: the issue, the pinned commit, the hidden tests and the message to Wivyn. */
function taskOf(name: string, value: { issue?: unknown; start?: unknown; tests?: unknown; prompt?: unknown }): Task {
  const { issue, start, tests, prompt } = value;
  const text = (field: unknown): field is string => typeof field === 'string' && field.length > 0;
  if (!text(issue) || !text(start) || !/^[0-9a-f]{7,40}$/.test(start) || !text(prompt) || !Array.isArray(tests) || !tests.length || !tests.every(text)) {
    throw new Error(`evals/coding/${name}/task.json needs issue, start (a commit), prompt and tests`);
  }
  return { name, patch: join(TASKS, name, 'break.patch'), issue, start, tests, prompt };
}

async function runTask(task: Task, repetition: number): Promise<EvalResult> {
  const root = await mkdtemp(join(scratch, `${task.name}-`));
  const project = join(root, 'project');
  await prepareProject(task, project);
  const before = meter.usage();
  const started = Date.now();
  const heartwood = await openHeartwood(join(root, 'wivyn'), { off, env: { WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_BASE_URL: meter.baseUrl, WIVYN_MODEL_ID: model.id, WIVYN_MODEL_API_KEY: model.key } });
  let status: EvalResult['status'];
  let items: TranscriptItem[] = [];
  try {
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    const requestId = randomUUID();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: task.prompt + INSTRUCTIONS }));
    status = await finish(heartwood, conversationId, requestId);
    items = await transcript(heartwood, conversationId);
  } finally { await heartwood.close(); }
  const seconds = (Date.now() - started) / 1000;
  const usage = meter.since(before);
  const answer = items.flatMap(item => item.type === 'message' && item.role === 'wivyn' ? [item.text] : []).join('\n\n');
  await writeFile(join(output, `${task.name}-${repetition}.answer.md`), answer);
  const passed = await check(task, project, join(output, `${task.name}-${repetition}.check.log`));
  return { task: task.name, issue: task.issue, repetition, model: model.id, off, passed, status, toolCalls: items.filter(item => item.type === 'tool').length, seconds, ...usage };
}

/** The pinned tree without its history, with the task's implementation and tests removed, as one fresh commit. */
async function prepareProject(task: Task, project: string) {
  await mkdir(project, { recursive: true });
  await pipe(['git', '-C', repository, 'archive', task.start], ['tar', '-x', '-C', project]);
  await run('git', ['apply', task.patch], project);
  const identity = { GIT_AUTHOR_NAME: 'Wivyn eval', GIT_AUTHOR_EMAIL: 'eval@wivyn.invalid', GIT_COMMITTER_NAME: 'Wivyn eval', GIT_COMMITTER_EMAIL: 'eval@wivyn.invalid' };
  await run('git', ['init', '-q', '-b', 'main'], project);
  await run('git', ['add', '-A'], project);
  await run('git', ['commit', '-q', '-m', 'start'], project, identity);
  await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline', '--reporter=silent'], project);
}

/** The turn's settled status; one still working after the timeout is cancelled. */
async function finish(heartwood: TestHeartwood, conversationId: string, requestId: string): Promise<EvalResult['status']> {
  const status = async () => (await heartwood.conversations.snapshot({ conversationId, page: { limit: 0 } })).turns.find(turn => turn.requestId === requestId)?.status ?? 'pending';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = await status();
    if (current !== 'pending') return current;
    await pause(2000);
  }
  await heartwood.conversations.cancel({ conversationId, requestId });
  for (let i = 0; i < 60 && await status() === 'pending'; i++) await pause(1000);
  return 'timeout';
}

/** Every transcript item, oldest first. */
async function transcript(heartwood: TestHeartwood, conversationId: string) {
  const pages: TranscriptItem[][] = [];
  let before: number | undefined;
  do {
    const snapshot = await heartwood.conversations.snapshot({ conversationId, page: { limit: TRANSCRIPT_LIMITS.maxPage, ...before === undefined ? {} : { before } } });
    pages.unshift(snapshot.items);
    before = snapshot.page.before ?? undefined;
  } while (before !== undefined);
  return pages.flat();
}

/** Put the hidden tests back from the pinned commit and run them. */
async function check(task: Task, project: string, log: string) {
  for (const path of task.tests) {
    const content = await capture('git', ['-C', repository, 'show', `${task.start}:${path}`]);
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), content);
  }
  const { code, text } = await run('pnpm', ['exec', 'tsx', '--conditions=development', '--test', ...task.tests], project, {}, { allowFailure: true, timeoutMs: 10 * 60_000 });
  await writeFile(log, text);
  return code === 0;
}

/**
 * A loopback proxy in front of the provider. It counts chat completion requests and reads the token usage that
 * OpenAI-compatible responses report, streamed or not.
 */
async function openMeter(target: URL) {
  const total = { requests: 0, inputTokens: 0, outputTokens: 0 };
  let reported = false;
  const server = createServer(async (request, response) => {
    try {
      const body = await readBody(request);
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) headers.set(name, value);
      }
      const upstream = await fetch(new URL(request.url ?? '/', target.origin), { method: request.method ?? 'GET', headers, ...body.length ? { body } : {} });
      const completion = request.method === 'POST' && request.url?.endsWith('/chat/completions');
      if (completion) total.requests++;
      response.writeHead(upstream.status, Object.fromEntries([...upstream.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(name))));
      let text = '';
      const decoder = new TextDecoder();
      if (upstream.body) for await (const part of upstream.body) { response.write(part); if (completion) text += decoder.decode(part, { stream: true }); }
      response.end();
      const usage = completion ? usageOf(text) : undefined;
      if (usage) { reported = true; total.inputTokens += usage.prompt_tokens; total.outputTokens += usage.completion_tokens; }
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
    usage: () => ({ ...total }),
    since: (start: typeof total): Usage => ({
      requests: total.requests - start.requests,
      inputTokens: reported ? total.inputTokens - start.inputTokens : null,
      outputTokens: reported ? total.outputTokens - start.outputTokens : null,
    }),
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

type ReportedUsage = { prompt_tokens: number; completion_tokens: number };

/** The last usage a response reports: the final SSE chunk of a stream, or the body of a plain response. */
function usageOf(text: string): ReportedUsage | undefined {
  const bodies = text.trimStart().startsWith('{') ? [text] : text.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim());
  let found: ReportedUsage | undefined;
  for (const body of bodies) {
    let usage: Partial<ReportedUsage> | undefined;
    try { usage = (JSON.parse(body) as { usage?: Partial<ReportedUsage> }).usage; } catch { continue; } // [DONE] or a split line
    if (typeof usage?.prompt_tokens === 'number' && typeof usage.completion_tokens === 'number') found = { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens };
  }
  return found;
}

function summarize(list: EvalResult[]) {
  const sum = (pick: (result: EvalResult) => number | null) => list.some(result => pick(result) === null) ? null : list.reduce((total, result) => total + pick(result)!, 0);
  return {
    model: model.id, off, runs: list.length, passed: list.filter(result => result.passed).length,
    requests: sum(result => result.requests)!, toolCalls: sum(result => result.toolCalls)!, minutes: sum(result => result.seconds)! / 60,
    inputTokens: sum(result => result.inputTokens), outputTokens: sum(result => result.outputTokens),
    tasks: Object.fromEntries(tasks.map(task => [task.name, list.filter(result => result.task === task.name).map(result => result.passed)])),
  };
}

async function readBody(request: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

type RunOptions = { allowFailure?: boolean; timeoutMs?: number };
/** `text` is stdout and stderr as they came; `stdout` alone is the command's output. */
function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, { allowFailure = false, timeoutMs = 5 * 60_000 }: RunOptions = {}) {
  return new Promise<{ code: number; text: string; stdout: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs });
    let text = ''; let stdout = '';
    child.stdout.on('data', part => { text += part; stdout += part; });
    child.stderr.on('data', part => { text += part; });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0 || allowFailure) resolve({ code: code ?? 1, text, stdout });
      else reject(new Error(`${command} ${args.join(' ')} failed (${code}):\n${text.slice(-2000)}`));
    });
  });
}

async function capture(command: string, args: string[]) {
  return (await run(command, args, repository)).stdout;
}

/** `left | right` without a shell. */
function pipe(left: string[], right: string[]) {
  return new Promise<void>((resolve, reject) => {
    const source = spawn(left[0]!, left.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] });
    const sink = spawn(right[0]!, right.slice(1), { stdio: ['pipe', 'inherit', 'inherit'] });
    source.stdout.pipe(sink.stdin);
    source.on('error', reject); sink.on('error', reject);
    sink.on('close', code => code === 0 ? resolve() : reject(new Error(`${right.join(' ')} failed (${code})`)));
  });
}
