import { self as contract, serve } from '@wivyn/protocol';
import { lazyMindParticipant } from '../../runtime/mind-rows.js';
import { defineModule } from '../../runtime/module.js';
import { expectationLedger } from './expectations.js';
import { selfReview } from './review.js';
import { selfRewind } from './rewind.js';
import { stanceLedger } from './stances.js';
import { openSelfStore } from './store.js';
import type { SelfApi } from './types.js';
import { selfViews } from './views.js';
export default defineModule(ctx => {
  let store: Awaited<ReturnType<typeof openSelfStore>>;
  let stances: ReturnType<typeof stanceLedger>;
  let expectations: ReturnType<typeof expectationLedger>;
  return {
    name: 'self',
    rootOnly: true,
    methods: serve(
      contract,
      selfViews(() => store.db, ctx),
    ),
    api: {
      reviewState: reviewed => selfReview(store.db).state(reviewed),
      reviewPlan: (raw, context) => selfReview(store.db).plan(raw, context),
      forgetEpisodes: (ids, remaining, now) => selfReview(store.db).forget(ids, remaining, now),
      ownerState: at => store.ownerState(at),
      proposeOwnerState: (s, t, at) => store.proposeOwnerState(s, t, at),
      heldStances: ids => stances.heldStances(ids),
      stancesOn: ids => stances.stancesOn(ids),
      pressureCount: id => stances.pressureCount(id),
      proposeStance: (p, c) => stances.proposeStance(p, c),
      ground: (at, createdAt) => store.ground(at, createdAt),
      heldDispositions: (at, createdAt) => store.heldDispositions(at, createdAt),
      pendingExpectations: at => expectations.pendingExpectations(at),
      expireExpectations: at => expectations.expireExpectations(at),
      expect: (p, t, at) => expectations.expect(p, t, at),
      settleExpectation: (p, c) => expectations.settleExpectation(p, c),
    } satisfies SelfApi,
    contributes: {
      'pulse.participant': lazyMindParticipant('self', () => store.participant, {
        onRewind: (turns, mode) => selfRewind(store.db, turns, mode, ctx.now()),
      }),
    },
    async start() {
      store = await openSelfStore(ctx.directory, ctx.now, () => ctx.emit('changed', {}));
      expectations = expectationLedger(store.db);
      stances = stanceLedger(store.db);
    },
    stop() {
      store?.close();
    },
  };
});
