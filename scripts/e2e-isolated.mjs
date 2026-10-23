import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const root = resolve(import.meta.dirname, '..');
const name = `wivyn-e2e-${randomUUID()}`;
const image = `${name}:local`;
let built = false;
let created = false;
let interrupted = 0;
let child;
let artifacts;
let dockerOptions = [];
const dockerEnv = { ...process.env };
function dockerSync(args, options = {}) {
  return spawnSync('docker', [...dockerOptions, ...args], { env: dockerEnv, ...options });
}
function run(args, { capture = false, log } = {}) {
  return new Promise((done, reject) => {
    const current = spawn('docker', [...dockerOptions, ...args], { cwd: root, env: dockerEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    child = current;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      console.error(`Docker ${args[0]} timed out; stopping this operation.`);
      current.kill('SIGTERM');
    }, args[0] === 'build' ? 900_000 : args[0] === 'start' ? 1_800_000 : 30_000);
    timer.unref();
    let output = '';
    const stream = log ? createWriteStream(join(artifacts, log)) : undefined;
    current.stdout.on('data', data => { if (capture) output += data; else process.stdout.write(data); stream?.write(data); });
    current.stderr.on('data', data => { process.stderr.write(data); stream?.write(data); });
    current.on('error', error => { clearTimeout(timer); stream?.end(); reject(error); });
    current.on('close', code => { clearTimeout(timer); stream?.end(); if (child === current) child = undefined; done({ code: timedOut ? 1 : code ?? 1, output: output.trim() }); });
  });
}
// Docker prints times like "2026-10-23 05:16:29 +0000 UTC".
function createdAt(text) {
  const match = /^(\S+) (\S+) ([+-]\d{2})(\d{2})/.exec(text);
  return match ? Date.parse(`${match[1]}T${match[2]}${match[3]}:${match[4]}`) : NaN;
}
// Removes what interrupted earlier runs left behind: stopped wivyn-e2e containers, then their
// images. Only items older than an hour go, longer than a whole run (build 15 min + test 30 min),
// so a concurrent run in another worktree keeps its container and image. Failures only warn.
async function sweepStale() {
  const cutoff = Date.now() - 3_600_000;
  const stale = output => output.split('\n').map(line => line.split('\t')).filter(([name, time]) => name && createdAt(time) < cutoff).map(([name]) => name);
  const containers = await run(['ps', '-a', '--filter', 'name=^wivyn-e2e-', '--filter', 'status=exited', '--filter', 'status=created', '--format', '{{.Names}}\t{{.CreatedAt}}'], { capture: true });
  for (const name of containers.code === 0 ? stale(containers.output) : []) {
    if ((await run(['rm', name], { capture: true })).code !== 0) console.error(`Could not remove stale container ${name}.`);
  }
  const images = await run(['images', '--filter', 'reference=wivyn-e2e-*', '--format', '{{.Repository}}:{{.Tag}}\t{{.CreatedAt}}'], { capture: true });
  for (const reference of images.code === 0 ? stale(images.output) : []) {
    if ((await run(['image', 'rm', reference], { capture: true })).code !== 0) console.error(`Could not remove stale image ${reference}.`);
  }
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = code;
    if (created) dockerSync(['stop', '--time', '10', name], { stdio: 'ignore', timeout: 20_000 });
    child?.kill('SIGTERM');
  });
}
let exit = 1;
try {
  // Resolve Docker's context-over-host precedence before pinning every operation.
  let endpoint = process.env.DOCKER_HOST;
  if (process.env.DOCKER_CONTEXT || !endpoint) {
    const context = await run(['context', 'inspect', ...(process.env.DOCKER_CONTEXT ? [process.env.DOCKER_CONTEXT] : []), '--format', '{{.Endpoints.docker.Host}}'], { capture: true });
    if (context.code !== 0) throw new Error('Cannot resolve Docker context. Select a local Unix-socket daemon (for example orbstack).');
    endpoint = context.output;
  }
  if (!/^unix:\/\/\/[^\s?#]+$/.test(endpoint ?? '')) throw new Error('Isolated E2E requires a local Docker Unix socket; remote SSH/TCP contexts and DOCKER_HOST endpoints are blocked before source upload. Select the local orbstack context.');
  dockerOptions = ['--host', endpoint];
  for (const key of ['DOCKER_CONTEXT', 'DOCKER_HOST', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'BUILDX_BUILDER', 'BUILDKIT_HOST']) delete dockerEnv[key];
  const info = await run(['info', '--format', '{{.OSType}}/{{.Architecture}}'], { capture: true });
  if (info.code !== 0) throw new Error('Docker daemon unavailable. Start OrbStack yourself and check docker info.');
  if (!info.output.startsWith('linux/')) throw new Error(`A Linux Docker engine is required; got ${info.output}`);
  await sweepStale();
  await mkdir(join(root, 'e2e-artifacts'), { recursive: true });
  artifacts = await mkdtemp(join(root, 'e2e-artifacts', 'run-'));
  console.log(`Isolated artifacts: ${artifacts}`);
  await writeFile(join(artifacts, 'environment.json'), JSON.stringify({ host: process.platform, arch: process.arch, docker: info.output, endpoint, builder: 'default (daemon-bound docker driver)', container: name }, null, 2));
  if (interrupted) throw new Error('Interrupted during preflight.');
  const build = await run(['build', '--tag', image, '--builder', 'default', '--file', 'tests/isolated/Dockerfile', '.'], { log: 'build.log' });
  built = build.code === 0;
  if (build.code !== 0 || interrupted) throw new Error('Docker image build failed or interrupted; see build.log.');
  created = true;
  const create = await run(['create', '--name', name, '--init', '--network', 'none', '--security-opt', `seccomp=${join(root, 'tests/isolated/seccomp.json')}`, '--shm-size', '1g', '--pids-limit', '512', image]);
  if (create.code !== 0) throw new Error('Docker container creation failed.');
  if (interrupted) throw new Error('Interrupted before test start.');
  const test = await run(['start', '--attach', name], { log: 'electron.log' });
  const state = await run(['inspect', '--format', '{{.State.ExitCode}}', name], { capture: true });
  exit = test.code === 0 && state.code === 0 ? Number(state.output) : test.code || 1;
} catch (error) {
  console.error(`Isolated E2E failed: ${error.code === 'ENOENT' ? 'Docker CLI not found. Install/enable the OrbStack Docker CLI and check docker info.' : error.message}`);
  exit = 1;
} finally {
  if (created) {
    dockerSync(['stop', '--time', '10', name], { stdio: 'ignore', timeout: 20_000 });
    for (const directory of ['test-results', 'playwright-report']) {
      const result = await run(['cp', `${name}:/work/${directory}`, join(artifacts, directory)]);
      if (result.code !== 0) {
        console.error(`No ${directory} exported (tests may not have reached the reporter).`);
        if (exit === 0) exit = 1;
      }
    }
    const removed = await run(['rm', '--force', name]);
    if (removed.code !== 0) { console.error(`Cleanup failed: remove only ${name} manually.`); exit = 1; }
  }
  if (built) {
    const removed = await run(['image', 'rm', image]);
    if (removed.code !== 0) { console.error(`Image cleanup failed: ${image}`); exit = 1; }
  }
  if (artifacts) await writeFile(join(artifacts, 'result.json'), JSON.stringify({ exitCode: interrupted || exit, interrupted: Boolean(interrupted) }, null, 2));
}
process.exitCode = interrupted || exit;
