import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ModuleError, type Call } from '@wivyn/protocol';
import { serveChannel, type ParentPort } from './runtime/channel.js';
import { openRuntime, type Runtime, type RuntimeOptions } from './runtime/runtime.js';
import { builtInModules } from './modules/index.js';

type Options = Partial<Pick<RuntimeOptions, 'home' | 'dataDirectory' | 'modules'>> & { port?: ParentPort | undefined };

/**
 * The core in Electron's utility process: list the built-in Modules, open Runtime, and serve it over the private parent
 * port. By default the environment chooses the home (`WIVYN_HOME`) and the data directory (`WIVYN_DATA_DIRECTORY`).
 * `WIVYN_OFF` (comma-separated module names) leaves modules out for the desktop E2E suite; it is not an owner setting.
 */
export async function startDesktop(options: Options = {}) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const {
    port = (process as unknown as { parentPort?: ParentPort }).parentPort,
    home = process.env.WIVYN_HOME ?? join(homedir(), '.wivyn'),
    dataDirectory = resolve(process.env.WIVYN_DATA_DIRECTORY ?? 'data'),
    modules = builtInModules(),
  } = options;
  // Never fall back to an HTTP adapter: the private port is the only way in.
  if (!port) throw new Error('Private desktop parent port required.');
  let runtime: Runtime | undefined;
  // The channel listens before Runtime opens: attaching a listener puts Electron's port into flowing mode, so a
  // listener attached after `await openRuntime` would drop the window's first calls. Those calls wait for startup.
  const startup = (async () => {
    try {
      const off = process.env.WIVYN_OFF?.split(',').filter(Boolean) ?? [];
      runtime = await openRuntime({ home, dataDirectory, modules, off, onEvent: event => channel.emit(event) });
    } catch { /* Fail closed: every call answers runtime_unavailable. */ }
  })();
  const dispatch = async (call: Call) => {
    await startup;
    if (!runtime) throw new ModuleError('runtime_unavailable');
    return runtime.call(call);
  };
  const channel = serveChannel(port, dispatch, async () => { await startup; await runtime?.close(); });
  void channel.closed.then(() => process.exit(0));
  // Ctrl+C or closing a terminal signals the whole process group. Main answers with a graceful close; dying here first
  // would leave engine.lock behind and block the next start.
  process.on('SIGINT', () => {});
  process.on('SIGHUP', () => {});
  process.on('SIGTERM', () => { void startup.then(async () => { await runtime?.close(); process.exit(0); }); });
  await startup;
}
