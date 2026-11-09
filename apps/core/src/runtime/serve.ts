import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ModuleError, type Call } from '@wivyn/protocol';
import { serveChannel, type Streams } from './channel.js';
import { openRuntime, type Runtime, type RuntimeOptions } from './runtime.js';
import { builtInModules } from '../modules/index.js';

type Options = Partial<Pick<RuntimeOptions, 'home' | 'dataDirectory' | 'modules'> & Streams> & {
  /** What happens once the channel has closed and the runtime has stopped; the process exits by default. */
  readonly exit?: () => void;
};

/**
 * The core as a child process of the app: open the runtime over the built-in modules and serve it over stdin and
 * stdout. The environment chooses the home (`WIVYN_HOME`) and the data directory (`WIVYN_DATA_DIRECTORY`).
 * `WIVYN_OFF` (comma-separated module names) leaves modules out for tests and evaluations; it is not an owner setting.
 */
export async function startCore(options: Options = {}) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const {
    input = process.stdin,
    output = process.stdout,
    log = (message: string) => { process.stderr.write(`${message}\n`); },
    home = process.env.WIVYN_HOME ?? join(homedir(), '.wivyn'),
    dataDirectory = resolve(process.env.WIVYN_DATA_DIRECTORY ?? 'data'),
    modules = builtInModules(),
    exit = () => process.exit(0),
  } = options;
  let runtime: Runtime | undefined;
  // The channel reads from the start; calls that arrive while the runtime opens wait for it.
  const startup = (async () => {
    try {
      const off = process.env.WIVYN_OFF?.split(',').filter(Boolean) ?? [];
      runtime = await openRuntime({ home, dataDirectory, modules, off, onEvent: event => channel.emit(event) });
    } catch (error) {
      // Fail closed: every call answers runtime_unavailable, and stderr says why.
      log(`runtime failed to open: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  const dispatch = async (call: Call) => {
    await startup;
    if (!runtime) throw new ModuleError('runtime_unavailable');
    return runtime.call(call);
  };
  const channel = serveChannel({ input, output, log }, dispatch, async () => { await startup; await runtime?.close(); });
  void channel.closed.then(exit);
  if (input === process.stdin) {
    // Dying on a signal would leave engine.lock behind and block the next start, so every one closes gracefully.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => { void channel.shutdown(); });
  }
  await startup;
  return channel;
}
