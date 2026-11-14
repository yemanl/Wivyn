import { join } from 'node:path';
import { defineModule } from '../../runtime/module.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA } from './log.js';
import { mindQueue, QUEUE_SCHEMA } from './queue.js';
import { mindInput, INJECTIONS_SCHEMA } from './input.js';
import type { InputContribution } from '../conversations/input.js';
import type { PulseApi } from './types.js';

export default defineModule(ctx => {
  let store: Awaited<ReturnType<typeof openMindStore>>;
  let log: ReturnType<typeof mindLog>;
  let queue: ReturnType<typeof mindQueue>;
  let input: InputContribution;
  const api: PulseApi = {
    async commit(draft) { return log.commit(draft); },
    async revert(id) { return log.revert(id); },
    drainDue: () => queue.drainDue(),
  };
  return {
    name: 'pulse', rootOnly: true, api,
    contributes: { 'conversations.input': value => input(value) },
    async start() {
      store = await openMindStore(join(ctx.directory, 'pulse.sqlite'), [LOG_SCHEMA, QUEUE_SCHEMA, INJECTIONS_SCHEMA]);
      log = mindLog(store, () => ctx.contributions('pulse.participant'), ctx.now);
      queue = mindQueue(store, ctx);
      input = mindInput(store, ctx);
    },
    async ready() { log.replay(); await queue.start(); },
    async stop() { await queue?.stop(); store?.close(); },
  };
});
