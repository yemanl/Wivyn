import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindJobHandler } from './queue.js';
import type { mindLog } from './log.js';
export function cueJobs(db:DatabaseSync,ctx:ModuleContext,log:ReturnType<typeof mindLog>){
  function scan(){
    if(!ctx.has('models')||!ctx.has('memory'))return;
    const model=ctx.use('models').embeddingModel()?.fingerprint??null;
    const memory=ctx.use('memory');
    const pending=model?memory.cues().some(cue=>cue.embedded?.model!==model||cue.embedded.textHash!==cue.textHash):memory.hasCueData();
    if(!pending)return;
    const checkpoint=JSON.stringify({model});
    if(db.prepare("SELECT 1 FROM jobs WHERE kind='embed' AND checkpoint=? AND state IN ('pending','running','failed')").get(checkpoint))return;
    db.prepare("INSERT INTO jobs VALUES (?,'embed',NULL,NULL,NULL,?,'pending',0,?,?,?)").run(randomUUID(),checkpoint,ctx.now(),ctx.now(),ctx.now());
  }
  const handler:MindJobHandler={kind:'embed',async run(job){
    if(!ctx.has('models')||!ctx.has('memory'))return;
    const model=job.model??null,models=ctx.use('models'),memory=ctx.use('memory');
    const current=()=>models.embeddingModel()?.fingerprint??null;
    if(current()!==model)return;
    if(model===null){
      const ops=memory.embedPlan({model,values:[],weave:false,now:ctx.now()});
      if(ops.length)log.commit({origin:'tool',summary:'Removed optional cue vectors and similarity edges',ops});
      return;
    }
    while(true){
      job.signal.throwIfAborted();
      if(current()!==model)return;
      const batch=memory.cues().filter(cue=>cue.embedded?.model!==model||cue.embedded.textHash!==cue.textHash).slice(0,32);
      if(!batch.length)break;
      const vectors=await models.embed(batch.map(cue=>cue.text),job.signal);
      job.signal.throwIfAborted();
      if(current()!==model)return;
      if(!vectors)throw new Error('embedding_unavailable');
      const ops=memory.embedPlan({model,values:batch.map((cue,index)=>({nodeId:cue.nodeId,textHash:cue.textHash,vector:vectors[index]!})),weave:false,now:ctx.now()});
      if(ops.length)log.commit({origin:'tool',summary:'Embedded node titles and recall cues',ops});
    }
    const ops=memory.embedPlan({model,values:[],weave:true,now:ctx.now()});
    if(ops.length)log.commit({origin:'tool',summary:'Wove recall cue similarity edges',ops});
  }};
  return {scan,handler};
}
