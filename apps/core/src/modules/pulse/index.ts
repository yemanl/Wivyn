import { join } from 'node:path';
import { defineModule } from '../../runtime/module.js';
import { openMindStore } from '../../runtime/mind-store.js';
import { mindLog, LOG_SCHEMA } from './log.js';
import type { PulseApi } from './types.js';

export default defineModule(ctx => {
  let store: Awaited<ReturnType<typeof openMindStore>>;
  let log: ReturnType<typeof mindLog>;
  const api: PulseApi = {
    async commit(draft) { return log.commit(draft); },
    async revert(id) { return log.revert(id); },
  };
  return {
    name: 'pulse', rootOnly: true, api,
    async start() {
      store = await openMindStore(join(ctx.directory, 'pulse.sqlite'), [LOG_SCHEMA]);
      log = mindLog(store, () => ctx.contributions('pulse.participant'), ctx.now);
    },
    ready() { log.replay(); },
    stop() { store?.close(); },
  };
});
