import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { ModuleError, type Call } from '@wivyn/protocol';
import { serveChannel, type Streams } from './channel.js';
import {
  defaultChannelPaths,
  migrateLegacyCheckoutData,
  parseRuntimeChannel,
  type RuntimeChannel,
} from './channels.js';
import {
  openControlSocket,
  resolveControlSocketPath,
  type ControlSocketServer,
} from './control-socket.js';
import { openRuntime, type Runtime, type RuntimeOptions } from './runtime.js';
import { builtInModules } from '../modules/index.js';

type Options = Partial<Pick<RuntimeOptions, 'home' | 'dataDirectory' | 'channel' | 'userHome' | 'modules'> & Streams> & {
  /** Optional pre-channel `<repo>/data` directory to migrate once into Stable on first launch. */
  readonly legacyDataDirectory?: string | undefined;
  /** Run headless without terminating on stdin EOF (for `wivyn start` daemon and macOS LaunchAgent). */
  readonly daemon?: boolean | undefined;
  /** Optional explicit Unix domain socket path for daemon local control IPC (defaults to `<home>/core.sock`). */
  readonly controlSocketPath?: string | undefined;
  /** Invoked once the runtime has opened successfully. */
  readonly onReady?:
    | ((info: {
        readonly home: string;
        readonly dataDirectory: string;
        readonly channel: RuntimeChannel;
        readonly controlSocketPath?: string | undefined;
      }) => void | Promise<void>)
    | undefined;
  /** What happens once the channel has closed and the runtime has stopped; the process exits by default. */
  readonly exit?: (code?: number) => void;
};

/**
 * The core as a child process of the app (stdio) or as a standalone headless daemon (`daemon: true`):
 * open the runtime over the built-in modules and serve it. The environment chooses the channel
 * (`WIVYN_CHANNEL`), home (`WIVYN_HOME`) and data directory (`WIVYN_DATA_DIRECTORY`). `WIVYN_OFF`
 * (comma-separated module names) applies only to UITest.
 */
export async function startCore(options: Options = {}) {
  const daemon = options.daemon ?? process.env.WIVYN_DAEMON === '1';
  const {
    input = daemon ? new PassThrough() : process.stdin,
    output = daemon
      ? new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        })
      : process.stdout,
    log = (message: string) => { process.stderr.write(`${message}\n`); },
    exit = (code = 0) => process.exit(code),
  } = options;

  let runtime: Runtime | undefined;
  let controlSocket: ControlSocketServer | undefined;
  let startupFailed = false;
  const keepAlive = daemon ? setInterval(() => {}, 60_000) : undefined;
  let shutdownChannel: (() => Promise<void>) | undefined;

  const dispatch = async (call: Call) => {
    if (!runtime) await startup;
    if (!runtime) throw new ModuleError('runtime_unavailable');
    return runtime.call(call);
  };

  // The channel reads from the start; calls that arrive while the runtime opens wait for it.
  const startup = (async () => {
    try {
      const runtimeChannel = options.channel ?? parseRuntimeChannel(process.env.WIVYN_CHANNEL) ?? 'dev';
      const allowDotEnv = runtimeChannel === 'dev' && process.env.WIVYN_ISOLATED_TEST !== '1';
      if (allowDotEnv && existsSync('.env')) process.loadEnvFile('.env');

      const userHome = options.userHome ?? (process.env.HOME || homedir());
      let home = options.home ?? process.env.WIVYN_HOME;
      let dataDirectory = options.dataDirectory ?? process.env.WIVYN_DATA_DIRECTORY;

      if (runtimeChannel === 'uitest') {
        if (!home?.trim() || !dataDirectory?.trim()) {
          throw new Error('uitest_requires_explicit_paths');
        }
      } else {
        const defaults = defaultChannelPaths(runtimeChannel, { userHome });
        home ??= defaults.home;
        dataDirectory ??= defaults.dataDirectory;
      }

      const legacyDataDirectory = options.legacyDataDirectory ?? process.env.WIVYN_LEGACY_DATA_DIRECTORY;
      if (runtimeChannel === 'stable' && legacyDataDirectory?.trim()) {
        await migrateLegacyCheckoutData({
          legacyDataDirectory: legacyDataDirectory.trim(),
          stableDataDirectory: dataDirectory,
        });
      }

      const resolvedDataDirectory = resolve(dataDirectory);
      const modules = options.modules ?? builtInModules();
      const off = runtimeChannel === 'uitest' ? process.env.WIVYN_OFF?.split(',').filter(Boolean) ?? [] : [];
      runtime = await openRuntime({
        home,
        dataDirectory: resolvedDataDirectory,
        channel: runtimeChannel,
        ...(options.userHome ? { userHome: options.userHome } : {}),
        modules,
        off,
        onEvent: event => channel.emit(event),
      });
      if (daemon) {
        const socketPath = options.controlSocketPath ?? resolveControlSocketPath(home);
        controlSocket = await openControlSocket({ socketPath, dispatch, log });
      }
      await options.onReady?.({
        home,
        dataDirectory: resolvedDataDirectory,
        channel: runtimeChannel,
        ...(controlSocket ? { controlSocketPath: controlSocket.path } : {}),
      });
    } catch (error) {
      startupFailed = true;
      // Fail closed: every call answers runtime_unavailable, and stderr says why.
      log(`runtime failed to open: ${error instanceof Error ? error.message : String(error)}`);
      if (daemon) {
        queueMicrotask(() => { void shutdownChannel?.(); });
      }
    }
  })();
  const signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];
  const detachSignals = () => {
    for (const { signal, handler } of signalHandlers) {
      process.off(signal, handler);
    }
    signalHandlers.length = 0;
  };
  const channel = serveChannel({ input, output, log }, dispatch, async () => {
    if (keepAlive) clearInterval(keepAlive);
    detachSignals();
    await startup;
    await controlSocket?.close();
    await runtime?.close();
  });
  shutdownChannel = channel.shutdown;
  void channel.closed.then(() => exit(startupFailed && daemon ? 1 : 0));
  if (input === process.stdin || daemon) {
    // Dying on a signal would leave engine.lock behind and block the next start, so every one closes gracefully.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      const handler = () => { void channel.shutdown(); };
      signalHandlers.push({ signal, handler });
      process.on(signal, handler);
    }
  }
  await startup;
  return channel;
}
