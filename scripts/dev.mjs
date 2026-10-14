import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const engine = spawn(process.execPath, [fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)), '--conditions=development', 'apps/engine/src/main.ts'], {
  cwd: root, stdio: 'inherit', detached: process.platform !== 'win32',
});
const engineStopped = new Promise(resolve => engine.once('close', resolve));
let web;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (engine.pid !== undefined) {
    try { process.kill(process.platform === 'win32' ? engine.pid : -engine.pid, 'SIGTERM'); }
    catch (error) { if (error.code !== 'ESRCH') process.stderr.write(`${error.message}\n`); }
  }
  await web?.close();
  await engineStopped;
  process.exit(code);
}
engine.once('exit', code => { void stop(code === 0 ? 1 : code ?? 1); });
engine.once('error', error => { process.stderr.write(`${error.message}\n`); void stop(1); });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void stop(0); });
try {
  web = await createServer({ root: `${root}apps/web` });
  if (!stopping) { await web.listen(); web.printUrls(); }
  else await web.close();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  await stop(1);
}
