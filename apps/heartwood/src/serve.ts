import { existsSync } from 'node:fs';
import { VineError, type Call } from '@wivyn/accord';
import { openAgent, type Agent } from './agent.js';
import { builtIns } from './built-ins.js';
import { serveChannel, type ParentPort } from './trellis/channel.js';
import { createHost } from './trellis/host.js';

/** Heartwood in Electron's utility process: open the agent and serve the Vines over the private parent port. */
export async function startDesktop(options: Parameters<typeof openAgent>[0] = {}, port = (process as unknown as { parentPort?: ParentPort }).parentPort) {
  // Never fall back to an HTTP adapter: the private port is the only way in.
  if (!port) throw new Error('Private desktop parent port required.');
  if (existsSync('.env')) process.loadEnvFile('.env');
  let agent: Agent | undefined;
  let host: ReturnType<typeof createHost> | undefined;
  // The channel listens before the agent opens: attaching a listener puts Electron's port into flowing mode, so a
  // listener attached after `await openAgent` would drop the window's first calls. Those calls wait for startup.
  const startup = (async () => {
    try {
      agent = await openAgent({
        ...(process.env.WIVYN_DATA_DIRECTORY ? { dataDirectory: process.env.WIVYN_DATA_DIRECTORY } : {}),
        // New conversations name themselves from their first message; the E2E fixture turns this off for stable titles.
        autoTitle: process.env.WIVYN_AUTO_TITLE !== '0',
        onChanged: conversationId => channel.emit({ vine: 'conversations', event: 'changed', payload: { conversationId } }),
        ...options,
      });
      host = createHost(builtIns(agent));
    } catch { /* Fail closed: every call answers runtime_unavailable. */ }
  })();
  const dispatch = async (call: Call) => {
    await startup;
    if (!host) throw new VineError('runtime_unavailable');
    return host.call(call);
  };
  const channel = serveChannel(port, dispatch, async () => { await startup; await agent?.close(); });
  void channel.closed.then(() => process.exit(0));
  // Ctrl+C or closing a terminal signals the whole process group. Main answers with a graceful close; dying here first
  // would leave engine.lock behind and block the next start.
  process.on('SIGINT', () => {});
  process.on('SIGHUP', () => {});
  process.on('SIGTERM', () => { void startup.then(async () => { await agent?.close(); process.exit(0); }); });
  await startup;
}

