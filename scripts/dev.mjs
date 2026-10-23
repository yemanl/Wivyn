// `pnpm dev`: runs the Engine's HTTP diagnostic adapter on 127.0.0.1:4318 from source.
// The Engine runs in its own process group so a signal here stops it and anything it spawned.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const engine = spawn(process.execPath, ['--env-file-if-exists=.env', '--import=tsx', '--conditions=development', 'apps/heartwood/src/main.ts'], {
  cwd: root, stdio: 'inherit', detached: process.platform !== 'win32',
});
let stopping = false;
function stop() {
  stopping = true;
  if (engine.pid === undefined) return;
  try { process.kill(process.platform === 'win32' ? engine.pid : -engine.pid, 'SIGTERM'); }
  catch (error) { if (error.code !== 'ESRCH') process.stderr.write(`${error.message}\n`); }
}
// A signal is a requested stop (exit 0); the Engine exiting on its own is a failure.
engine.once('close', code => process.exit(stopping ? 0 : code === 0 ? 1 : code ?? 1));
engine.once('error', error => { process.stderr.write(`${error.message}\n`); process.exit(1); });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
