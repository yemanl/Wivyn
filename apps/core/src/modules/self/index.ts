import { defineModule } from '../../runtime/module.js';
import { openSelfStore } from './store.js';
import type { SelfApi } from './types.js';
export default defineModule(ctx=>{
  let store:Awaited<ReturnType<typeof openSelfStore>>;
  return {name:'self',rootOnly:true,api:{ground:at=>store.ground(at)} satisfies SelfApi,
    contributes:{'pulse.participant':{name:'self',validate:(ops,c)=>store.participant.validate(ops,c),conflicts:r=>store.participant.conflicts(r),apply:r=>store.participant.apply(r),appliedThrough:()=>store.participant.appliedThrough(),digest:()=>store.participant.digest()}},
    async start(){store=await openSelfStore(ctx.directory,ctx.now);},stop(){store?.close();}};
});
