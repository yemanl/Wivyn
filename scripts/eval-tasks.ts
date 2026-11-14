/**
 * What both ways of running the coding evaluation share (`pnpm eval`, `pnpm eval:gui`): the tasks in `evals/coding`, a
 * task's project at its pinned commit with the implementation and tests removed, and the hidden tests that decide.
 */
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repository = fileURLToPath(new URL('..', import.meta.url));
const TASKS = join(repository, 'evals', 'coding');
export const INSTRUCTIONS = '\n\n这是一次评测：不要询问 owner，需要决定的地方自己决定。做完后用一两句话说明你改了什么。';

export type Task = { name: string; patch: string; issue: string; start: string; tests: string[]; prompt: string };

export async function loadTasks(names?: string[]): Promise<Task[]> {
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

/** The pinned tree without its history, with the task's implementation and tests removed, as one fresh commit. */
export async function prepareProject(task: Task, project: string) {
  await mkdir(project, { recursive: true });
  await pipe(['git', '-C', repository, 'archive', task.start], ['tar', '-x', '-C', project]);
  await run('git', ['apply', task.patch], project);
  const identity = { GIT_AUTHOR_NAME: 'Wivyn eval', GIT_AUTHOR_EMAIL: 'eval@wivyn.invalid', GIT_COMMITTER_NAME: 'Wivyn eval', GIT_COMMITTER_EMAIL: 'eval@wivyn.invalid' };
  await run('git', ['init', '-q', '-b', 'main'], project);
  await run('git', ['add', '-A'], project);
  await run('git', ['commit', '-q', '-m', 'start'], project, identity);
  await run('pnpm', ['install', '--frozen-lockfile', '--prefer-offline', '--reporter=silent'], project);
}

/** Put the hidden tests back from the pinned commit and run them. */
export async function check(task: Task, project: string, log: string) {
  for (const path of task.tests) {
    const content = await capture('git', ['-C', repository, 'show', `${task.start}:${path}`]);
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), content);
  }
  const { code, text } = await run('pnpm', ['exec', 'tsx', '--conditions=development', '--test', ...task.tests], project, {}, { allowFailure: true, timeoutMs: 10 * 60_000 });
  await writeFile(log, text);
  return code === 0;
}

type RunOptions = { allowFailure?: boolean; timeoutMs?: number };
/** `text` is stdout and stderr as they came; `stdout` alone is the command's output. */
export function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, { allowFailure = false, timeoutMs = 5 * 60_000 }: RunOptions = {}) {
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
