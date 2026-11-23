import { emotion as contract, serve } from '@wivyn/protocol';
import { lazyMindParticipant } from '../../runtime/mind-rows.js';
import { defineModule } from '../../runtime/module.js';
import { emotionSleep } from './sleep.js';
import { openEmotionStore } from './store.js';
import type { EmotionApi } from './types.js';
import { emotionViews } from './views.js';
export default defineModule(ctx => {
  let store: Awaited<ReturnType<typeof openEmotionStore>>;
  const api: EmotionApi = {
    sleepPlan: (now, id) => emotionSleep(store.db).plan(now, id),
    settle: (from, at) => store.settle(from, at),
    concerns: () => store.concerns(),
    moodAt: at => store.moodAt(at),
    resonate: (markers, at) => store.resonate(markers, at),
    appraise: (input, at) => store.appraise(input, at),
    dueConcerns: (at, text) => store.dueConcerns(at, text),
    pressure: at => store.pressure(at),
    concern: (change, at) => store.concern(change, at),
  };
  return {
    name: 'emotion',
    rootOnly: true,
    api,
    methods: serve(
      contract,
      emotionViews(() => store.db, ctx),
    ),
    contributes: {
      'pulse.participant': lazyMindParticipant('emotion', () => store.participant, {
        onRewind: (turns, mode) => store.rewind(turns, mode),
      }),
    },
    async start() {
      store = await openEmotionStore(ctx.directory, ctx.now, undefined, () => ctx.emit('changed', {}));
    },
    stop() {
      store?.close();
    },
  };
});
