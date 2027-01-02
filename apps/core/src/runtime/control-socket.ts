import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, rmdir, unlink } from 'node:fs/promises';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { serveChannel, type Dispatch } from './channel.js';

// macOS sockaddr_un.sun_path is 104 bytes including NUL; leave safe headroom.
const MAX_UNIX_SOCKET_PATH_BYTES = process.platform === 'darwin' ? 100 : 104;
const FALLBACK_DIR_PREFIX = 'wivyn-sock-';
const PROBE_TIMEOUT_MS = 400;
const DEFAULT_CALL_TIMEOUT_MS = 10_000;

export type ControlSocketErrorKind =
  | 'unavailable'
  | 'permission_denied'
  | 'timeout'
  | 'protocol'
  | 'module_error';

export class ControlSocketError extends Error {
  readonly kind: ControlSocketErrorKind;
  readonly code?: string | undefined;

  constructor(kind: ControlSocketErrorKind, message: string, code?: string) {
    super(message);
    this.name = 'ControlSocketError';
    this.kind = kind;
    this.code = code;
  }
}

/**
 * Resolves the local daemon Unix domain socket path for `home`.
 * Prefers `<home>/core.sock`; when that path exceeds the OS `sun_path` limit (e.g. macOS
 * temporary test directories under `/var/folders/...`), falls back to a deterministic private
 * `0700` directory under `/tmp` keyed by `sha256(resolve(home))`.
 */
export function resolveControlSocketPath(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.WIVYN_CONTROL_SOCKET?.trim();
  if (override) {
    const resolvedOverride = resolve(override);
    if (Buffer.byteLength(resolvedOverride) > MAX_UNIX_SOCKET_PATH_BYTES) {
      throw new Error(`control_socket_path_too_long:${resolvedOverride}`);
    }
    return resolvedOverride;
  }

  const resolvedHome = resolve(home);
  const preferred = join(resolvedHome, 'core.sock');
  if (Buffer.byteLength(preferred) <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return preferred;
  }

  const digest = createHash('sha256').update(resolvedHome).digest('hex').slice(0, 16);
  return join('/tmp', `${FALLBACK_DIR_PREFIX}${digest}`, 'core.sock');
}

function isFallbackSocketDir(dirPath: string): boolean {
  return dirname(dirPath) === '/tmp' && basename(dirPath).startsWith(FALLBACK_DIR_PREFIX);
}

function probeLiveSocket(socketPath: string): Promise<'live' | 'stale' | 'error'> {
  return new Promise(resolveProbe => {
    const client = createConnection(socketPath);
    let settled = false;
    const finish = (result: 'live' | 'stale' | 'error') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolveProbe(result);
    };
    const timer = setTimeout(() => finish('error'), PROBE_TIMEOUT_MS);
    timer.unref();
    client.once('connect', () => finish('live'));
    client.once('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ECONNREFUSED' || code === 'ENOENT') finish('stale');
      else finish('error');
    });
  });
}

async function prepareSocketPath(socketPath: string): Promise<void> {
  if (Buffer.byteLength(socketPath) > MAX_UNIX_SOCKET_PATH_BYTES) {
    throw new Error(`control_socket_path_too_long:${socketPath}`);
  }
  const parentDir = dirname(socketPath);
  const fallback = isFallbackSocketDir(parentDir);
  await mkdir(parentDir, { recursive: true, mode: 0o700 });
  if (fallback) {
    const dirInfo = await lstat(parentDir);
    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink() || (uid !== null && dirInfo.uid !== uid)) {
      throw new Error(`control_socket_dir_unsafe:${parentDir}`);
    }
    await chmod(parentDir, 0o700);
  }

  let existing: Awaited<ReturnType<typeof lstat>> | null = null;
  try {
    existing = await lstat(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!existing) return;

  if (!existing.isSocket() || existing.isSymbolicLink()) {
    throw new Error(`control_socket_invalid_path:${socketPath}`);
  }

  const probe = await probeLiveSocket(socketPath);
  if (probe === 'live') {
    throw new Error(`control_socket_in_use:${socketPath}`);
  }
  await unlink(socketPath).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
}

export type ControlSocketServer = {
  readonly path: string;
  close(): Promise<void>;
};

/**
 * Opens a local-only (`0600`) Unix domain socket serving the exact newline-delimited JSON
 * protocol (`serveChannel`) against the running Core `dispatch` function.
 */
export async function openControlSocket(options: {
  readonly socketPath: string;
  readonly dispatch: Dispatch;
  readonly log?: ((message: string) => void) | undefined;
}): Promise<ControlSocketServer> {
  const { socketPath, dispatch, log = () => {} } = options;
  await prepareSocketPath(socketPath);

  const sockets = new Set<Socket>();
  const channels = new Set<ReturnType<typeof serveChannel>>();

  const server: Server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {
      // Abrupt client disconnects must not disturb the daemon.
    });
    const clientChannel = serveChannel(
      { input: socket, output: socket, log },
      dispatch,
      async () => {},
    );
    channels.add(clientChannel);
    socket.once('close', () => {
      sockets.delete(socket);
      channels.delete(clientChannel);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(socketPath);
  });

  try {
    await chmod(socketPath, 0o600);
  } catch (error) {
    server.close();
    await unlink(socketPath).catch(() => {});
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    path: socketPath,
    close() {
      closing ??= (async () => {
        for (const ch of channels) {
          void ch.shutdown();
        }
        for (const sock of sockets) {
          sock.end();
          sock.destroy();
        }
        await new Promise<void>(resolveClose => {
          server.close(() => resolveClose());
        });
        await unlink(socketPath).catch(() => {});
        const parentDir = dirname(socketPath);
        if (isFallbackSocketDir(parentDir)) {
          await rmdir(parentDir).catch(() => {});
        }
      })();
      return closing;
    },
  };
}

/** Sends a single protocol call over the local Core Unix domain socket and awaits its reply. */
export async function callControlSocket<T = unknown>(
  socketPath: string,
  request: {
    readonly module: string;
    readonly method: string;
    readonly input?: unknown;
    readonly timeoutMs?: number | undefined;
  },
): Promise<T> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const callId = randomUUID();
  const payload = `${JSON.stringify({
    id: callId,
    module: request.module,
    method: request.method,
    input: request.input ?? {},
  })}\n`;

  return await new Promise<T>((resolveCall, rejectCall) => {
    const socket = createConnection(socketPath);
    let settled = false;
    let buffer = '';

    const finish = (outcome: { ok: true; value: T } | { ok: false; error: ControlSocketError }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (outcome.ok) resolveCall(outcome.value);
      else rejectCall(outcome.error);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        error: new ControlSocketError(
          'timeout',
          `Core did not respond to ${request.module}.${request.method} within ${timeoutMs}ms`,
        ),
      });
    }, timeoutMs);
    timer.unref();

    socket.once('connect', () => {
      socket.write(payload);
    });

    socket.on('data', chunk => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            finish({
              ok: false,
              error: new ControlSocketError('protocol', 'Received malformed JSON from Core control socket'),
            });
            return;
          }
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const msg = parsed as Record<string, unknown>;
            if (msg.id === callId) {
              if (msg.ok === true) {
                finish({ ok: true, value: msg.value as T });
                return;
              }
              const code = typeof msg.code === 'string' ? msg.code : 'unknown_error';
              finish({
                ok: false,
                error: new ControlSocketError('module_error', `Core returned error "${code}"`, code),
              });
              return;
            }
          }
        }
        nl = buffer.indexOf('\n');
      }
    });

    socket.once('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ENOTSOCK') {
        finish({
          ok: false,
          error: new ControlSocketError('unavailable', `Core control socket unavailable (${code})`, code),
        });
        return;
      }
      if (code === 'EACCES' || code === 'EPERM') {
        finish({
          ok: false,
          error: new ControlSocketError('permission_denied', `Permission denied accessing control socket (${code})`, code),
        });
        return;
      }
      finish({
        ok: false,
        error: new ControlSocketError('protocol', error.message || 'Control socket error', code),
      });
    });

    socket.once('end', () => {
      finish({
        ok: false,
        error: new ControlSocketError('protocol', 'Core closed the control socket before replying'),
      });
    });
  });
}
