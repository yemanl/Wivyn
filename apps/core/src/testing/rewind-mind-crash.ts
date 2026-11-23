import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createClient, conversations, rewind } from '@wivyn/protocol';
import { openRuntime } from '../runtime/runtime.js';
import { defineModule, type ModuleContext } from '../runtime/module.js';
import { BUILT_IN_MODULE_NAMES, builtInModules } from '../modules/index.js';
import { rewindModule } from '../modules/rewind/index.js';
import { gateway, streamed, settled } from './core.js';
import { memoryOp } from '../modules/memory/store.js';
import { nodeRow } from './memory-node.js';

const root = process.argv[2]!;
let ctx!: ModuleContext;
const model = await gateway((_body, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(streamed('Synthetic answer.'));
});
const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
const modules = builtInModules({ env: model.env() }).map((module, index) =>
  index === rewindIndex
    ? rewindModule({
        onFault(point) {
          if (point === 'after_mind') process.kill(process.pid, 'SIGKILL');
        },
      })
    : module,
);
modules.push(
  defineModule(c => ({
    name: 'fixture-rewind-kill',
    start() {
      ctx = c;
    },
  })),
);
const host = await openRuntime({
  home: join(root, 'home'),
  dataDirectory: join(root, 'data'),
  modules,
  off: ['title'],
  now: () => 1000,
});
const transport = () => ({
  call: (module: string, method: string, input: unknown) => host.call({ module, method, input }),
  on: () => () => {},
});
const conversation = createClient(conversations, transport);
const rewinder = createClient(rewind, transport);
const id = (await conversation.list({})).conversations[0]!.conversationId;
const requestId = randomUUID();
await conversation.submit({
  schemaVersion: 1,
  conversationId: id,
  requestId,
  message: 'Synthetic retractable turn.',
});
await settled({ conversations: conversation } as never, id);
await ctx.use('pulse').commit({
  origin: 'turn',
  kind: 'introspect',
  turn: { conversationId: id, requestId },
  summary: 'Synthetic mind source',
  ops: [
    memoryOp('nodes', nodeRow('retracted-fact', { kind: 'concept', source: 'told', confidence: 1 })),
    memoryOp('evidence', {
      node_id: 'retracted-fact',
      conversation_id: id,
      request_id: requestId,
      role: 'owner',
      quote: 'Synthetic retractable turn.',
      start: 0,
      end: 27,
    }),
  ],
});
const preview = await rewinder.preview({ conversationId: id, requestId });
await rewinder.apply({
  operationId: randomUUID(),
  conversationId: id,
  requestId,
  previewToken: preview.previewToken,
  mode: 'conversation_only',
});
throw new Error('did_not_crash');
