import { defineModule } from '../../runtime/module.js';
import { openSelfStore } from './store.js';
import { expectationLedger } from './expectations.js';
import type { SelfApi } from './types.js';
export default defineModule(ctx=>{
  let store:Awaited<ReturnType<typeof openSelfStore>>;
  let expectations:ReturnType<typeof expectationLedger>;
  return {name:'self',rootOnly:true,api:{ground:at=>store.ground(at),pendingExpectations:at=>expectations.pendingExpectations(at),expect:(p,t,at)=>expectations.expect(p,t,at),settleExpectation:(p,c)=>expectations.settleExpectation(p,c)} satisfies SelfApi,
    contributes:{'pulse.participant':{name:'self',validate:(ops,c)=>store.participant.validate(ops,c),conflicts:r=>store.participant.conflicts(r),apply:r=>store.participant.apply(r),appliedThrough:()=>store.participant.appliedThrough(),digest:()=>store.participant.digest()}},
    async start(){store=await openSelfStore(ctx.directory,ctx.now);expectations=expectationLedger(store.db);},stop(){store?.close();}};
});
