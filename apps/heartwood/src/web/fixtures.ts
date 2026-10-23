import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import type { WebFetchPorts, WebTarget } from './fetch.js';
import { createWebExtension } from './extension.js';
import type { WebPorts } from './extension.js';
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from '@earendil-works/chord/context';

export const publicIP = '93.184.216.34';
export async function origin(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const targets: WebTarget[] = []; const sockets: Socket[] = [];
  const fetch: WebFetchPorts = {
    resolve: async () => [{ address: publicIP, family: 4 }],
    dial: async (target, signal) => {
      targets.push(target);
      // Synthetic transport seam only: route the pinned public target to our offline fixture.
      const socket = connect({ host: '127.0.0.1', port: address.port, signal }); sockets.push(socket);
      await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
      Object.defineProperty(socket, 'remoteAddress', { value: target.address });
      return socket;
    },
  };
  return { fetch, targets, sockets, close: async () => {
    sockets.forEach(socket => socket.destroy()); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  } };
}
export function executor(ports: WebPorts) {
  const extension = createWebExtension(ports);
  return { extension, async call(name: string, args: unknown, signal?: AbortSignal) {
    const tool = extension.tools!.find(t => t.name === name)!;
    const result = await tool.execute(args as never, {} as never, signal ? withAbortSignal(signal, ctx) : ctx);
    return { result, value: JSON.parse((result.output as { text: string }[])[0]!.text) };
  } };
}
