import { randomUUID } from 'node:crypto';
import { openCore, gateway, toolCalls, until } from './core.js';

// Crash with a committed tool result, its next generation in flight and a follow-up in the inbox.
const root = process.argv[2]!;
let requests = 0;
const model = await gateway((_body, response) => {
  if (++requests !== 1) return;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(toolCalls({ id: 'append', name: 'bash', arguments: { command: 'printf x >> count && printf recorded' } }));
});
const core = await openCore(root, { env: model.env() });
const conversationId = await core.root();
await core.conversations.update({ action: 'project', conversationId, cwd: root });
await core.conversations.submit({ schemaVersion: 1, conversationId, requestId: process.argv[3]!, message: 'Record once.' });
await until(() => requests === 2);
await core.conversations.submit({
  schemaVersion: 1, conversationId, requestId: randomUUID(), mode: 'followUp', message: 'And then?',
});
process.kill(process.pid, 'SIGKILL');
