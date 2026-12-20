/**
 * The coding evaluation through the installed Wivyn Nightly (WIVYN-120, evals/README.md), with the model the owner
 * configured there:
 *
 *   pnpm eval:gui [--task a,b] [--repeat 2] [--timeout 20] [--keep]
 *
 * Each task is prepared and judged as in `pnpm eval`. In between, the app does the work: a new conversation with the
 * task's folder as its project, the task as one message, and the stop button if the turn outlasts the timeout. Unlike
 * `pnpm eval`, nothing counts model requests or tokens, no module can be left out, and the title module runs as usual.
 */
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { check, INSTRUCTIONS, loadTasks, prepareProject, repository, type Task } from './eval-tasks.js';
import { appVersion, openNightly, running, showProjects, type Status } from './nightly.js';

type GuiResult = { task: string; issue: string; repetition: number; model: string; passed: boolean; status: Status | 'timeout'; seconds: number };

const { values } = parseArgs({ options: {
  task: { type: 'string' }, repeat: { type: 'string', default: '1' }, timeout: { type: 'string', default: '20' }, keep: { type: 'boolean', default: false },
} });
const tasks = await loadTasks(values.task?.split(',').filter(Boolean));
const repeat = Number(values.repeat);
const timeoutMs = Number(values.timeout) * 60_000;
if (!Number.isInteger(repeat) || repeat < 1 || !(timeoutMs > 0)) throw new Error('--repeat must be a positive integer and --timeout a positive number of minutes');
if (await running()) throw new Error('Quit Wivyn Nightly first.');

// Real path, so the folder the app shows is the one the hidden tests run in.
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-eval-gui-')));
const output = join(repository, '.evals', `gui-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await mkdir(output, { recursive: true });
const runs: { task: Task; repetition: number; project: string }[] = [];
for (let repetition = 1; repetition <= repeat; repetition++) {
  for (const task of tasks) runs.push({ task, repetition, project: join(scratch, `eval-${task.name}-${repetition}`) });
}
for (const { task, project } of runs) await prepareProject(task, project);
const folders = runs.map(({ project }) => project);
await showProjects(folders, true);

const version = await appVersion();
const results: GuiResult[] = [];
let app: Awaited<ReturnType<typeof openNightly>> | undefined;
try {
  app = await openNightly();
  for (const { task, repetition, project } of runs) {
    const started = Date.now();
    await app.newConversation(project);
    const status: GuiResult['status'] = await app.turn(task.prompt + INSTRUCTIONS, timeoutMs) ?? 'timeout';
    const seconds = (Date.now() - started) / 1000;
    const passed = await check(task, project, join(output, `${task.name}-${repetition}.check.log`));
    const result = { task: task.name, issue: task.issue, repetition, model: app.model, passed, status, seconds };
    results.push(result);
    await appendFile(join(output, 'results.jsonl'), `${JSON.stringify(result)}\n`);
    console.log(`${passed ? 'pass' : 'FAIL'}  ${task.name.padEnd(20)} ${status.padEnd(9)} ${seconds.toFixed(0).padStart(5)} s`);
  }
  const summary = {
    app: version, model: app.model, machine: hostname(), runs: results.length, passed: results.filter(result => result.passed).length,
    minutes: results.reduce((total, result) => total + result.seconds, 0) / 60,
    tasks: Object.fromEntries(tasks.map(task => [task.name, results.filter(result => result.task === task.name).map(result => result.passed)])),
  };
  await writeFile(join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n${summary.passed}/${summary.runs} passed · ${summary.minutes.toFixed(1)} min · ${summary.model} · Nightly ${version}\n${output}`);
} finally {
  await app?.quit().catch(error => console.error(`Nightly did not quit: ${error}`));
  if (!await running()) await showProjects(folders, false);
  if (!values.keep) await rm(scratch, { recursive: true, force: true });
}
