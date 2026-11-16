import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';

// WIVYN-191: 200 serial files then ten concurrent pairs; WIVYN-195: --full-only requires all twenty suites. No retries.
const fullOnly = process.argv.includes('--full-only');
const root = process.argv[2] ?? '/tmp/wivyn-sqlite-export-cohort';
await mkdir(root); // Refuse to overwrite evidence from an earlier cohort.
const hashes: Record<string, string> = {};
for (const file of ['apps/core/src/runtime/sqlite-export.test.ts', 'apps/core/src/runtime/mind-seed.test.ts', 'apps/core/src/runtime/seed-wal.test.ts', 'scripts/test.mjs', 'evals/mind/bench/sqlite-export-cohort.ts', ...(fullOnly ? ['apps/core/src/modules/pulse/queue.test.ts', 'apps/core/src/modules/pulse/queue.ts', 'apps/core/src/modules/conversations/prefix.test.ts', 'evals/mind/deterministic/baseline.test.ts', 'evals/mind/model.ts', 'evals/mind/owner.ts', 'apps/core/src/testing/mind-replies.ts'] : [])]) hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex');
const result: any = { issue: fullOnly ? 'WIVYN-195' : 'WIVYN-191', serialRequired: !fullOnly, baselineHead: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), hashes, machine: { cpu: cpus()[0]?.model, cores: cpus().length, ram: totalmem(), release: release(), node: process.version, sqlite: process.versions.sqlite }, realModelRequests: 0, method: fullOnly ? 'ten serial groups of two concurrent complete pnpm test, all suites gate; no source changes or overlapping validation; zero retries' : '200 serial file invocations, then ten serial groups of two concurrent pnpm test; no source changes or overlapping validation; zero retries', serial: [], parallel: [], gates: {} };
const save = () => writeFile(join(root, 'results.json'), JSON.stringify(result, null, 2) + '\n');
const scoped = (name: string) => /VACUUM INTO and a one-step|post-warm zero-timeout writer|ordered read-only mind exports|SIGKILL then export preserves|read-only VACUUM after SIGKILL/.test(name);
async function run(label: string, args: string[]) {
  const stdout = await open(join(root, `${label}.out`), 'wx'), stderr = await open(join(root, `${label}.err`), 'wx');
  const start = performance.now();
  let status: { code: number | null; signal: NodeJS.Signals | null };
  try { status = await new Promise((resolve, reject) => { const child = spawn('pnpm', args, { stdio: ['ignore', stdout.fd, stderr.fd] }); child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }); }
  finally { await stdout.close(); await stderr.close(); }
  const elapsedMs = performance.now() - start, out = await readFile(join(root, `${label}.out`), 'utf8'), err = await readFile(join(root, `${label}.err`), 'utf8');
  const cases = [...out.matchAll(/^(ok|not ok) \d+ - (.+)$/gm)].map(match => ({ name: match[2]!, passed: match[1] === 'ok' && !/# (SKIP|TODO)/i.test(match[2]!) }));
  const targetCases = cases.filter(row => scoped(row.name));
  const metric = out.match(/# VACUUM INTO (\d+) ms \(writer \+(\d+)\); one-step backup (\d+) ms \(writer \+(\d+)\); progress (\d+)->(\d+)->(\d+)->(\d+); writer exit=0 stderr=empty/);
  return { label, ...status, elapsedMs, tests: Number(out.match(/^# tests (\d+)/m)?.[1] ?? 0), passed: Number(out.match(/^# pass (\d+)/m)?.[1] ?? 0), failed: Number(out.match(/^# fail (\d+)/m)?.[1] ?? 0), skipped: Number(out.match(/^# skipped (\d+)/m)?.[1] ?? 0), targetCases, failedCases: cases.filter(row => !row.passed), progress: metric ? { vacuumMs: Number(metric[1]), vacuumCommits: Number(metric[2]), backupMs: Number(metric[3]), backupCommits: Number(metric[4]), start: Number(metric[5]), during: Number(metric[6]), after: Number(metric[7]), final: Number(metric[8]), writerExitCode: 0, writerStderr: '' } : null, raw: { stdout: `${label}.out`, stderr: `${label}.err`, stdoutSha256: createHash('sha256').update(out).digest('hex'), stderrSha256: createHash('sha256').update(err).digest('hex') } };
}
try {
  if (!fullOnly) for (let index = 1; index <= 200; index++) {
    const row = await run(`serial-${String(index).padStart(3, '0')}`, ['exec', 'tsx', '--conditions=development', '--test', 'apps/core/src/runtime/sqlite-export.test.ts']);
    result.serial.push(row); await save(); console.log(JSON.stringify({ stage: 'serial', index, code: row.code, scoped: row.targetCases.filter(row => row.passed).length, total: row.targetCases.length }));
  }
  for (let group = 1; group <= 10; group++) {
    const lanes = await Promise.all([1, 2].map(lane => run(`parallel-${String(group).padStart(2, '0')}-${lane}`, ['test'])));
    result.parallel.push({ group, lanes }); await save(); console.log(JSON.stringify({ stage: 'parallel', group, lanes: lanes.map(row => ({ code: row.code, scoped: row.targetCases.filter(row => row.passed).length, total: row.targetCases.length, failed: row.failedCases })) }));
  }
  if (!fullOnly) result.gates.serial200 = result.serial.length === 200 && result.serial.every((row: any) => row.code === 0 && row.skipped === 0 && row.targetCases.length === 2 && row.targetCases.every((test: any) => test.passed));
  result.gates.parallel20ExportAndSeed = result.parallel.length === 10 && result.parallel.every((group: any) => group.lanes.length === 2 && group.lanes.every((row: any) => row.targetCases.length === 5 && row.targetCases.every((test: any) => test.passed)));
  result.otherParallelFailures = result.parallel.flatMap((group: any) => group.lanes.flatMap((row: any) => row.failedCases.filter((test: any) => !scoped(test.name)).map((test: any) => ({ group: group.group, lane: row.label, ...test }))));
  if (fullOnly) result.gates.parallel20AllSuites = result.parallel.length === 10 && result.parallel.every((group: any) => group.lanes.length === 2 && group.lanes.every((row: any) => row.code === 0 && row.tests > 0 && row.passed === row.tests && row.failed === 0 && row.skipped === 0));
  if ((!fullOnly && !result.gates.serial200) || !result.gates.parallel20ExportAndSeed || (fullOnly && !result.gates.parallel20AllSuites)) process.exitCode = 1;
} catch (error) { result.infrastructureFailure = error instanceof Error ? error.name : 'unknown'; process.exitCode = 1; }
finally { await save(); }
