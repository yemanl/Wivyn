import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ord } from '../../../apps/core/src/runtime/mind.js';
import { defineModule } from '../../../apps/core/src/runtime/module.js';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { typedFactOps } from '../../../apps/core/src/testing/memory-node.js';
import type { MemoryApi } from '../../../apps/core/src/modules/memory/types.js';
import type { EmotionApi } from '../../../apps/core/src/modules/emotion/types.js';
import type { PulseApi } from '../../../apps/core/src/modules/pulse/types.js';

export async function c1Metrics(seed:number){
  const root=await mkdtemp(join(tmpdir(),'wivyn-c1-metrics-'));
  let now=1000,memory!:MemoryApi,emotion!:EmotionApi,pulse!:PulseApi;
  const core=await openCore(root,{now:()=>now,extra:[defineModule(ctx=>({name:'fixture-c1-metrics',start(){memory=ctx.use('memory');emotion=ctx.use('emotion');pulse=ctx.use('pulse');}}))]});
  try{
    const ops=Array.from({length:8},(_,i)=>[
      ...typedFactOps(`cue-${i}`,{type:'workstream',record_path:`workstream/signal-${i}`,fact:`Synthetic event signal-${i} recorded.`,created_at:now}),
      ...typedFactOps(`association-${i}`,{type:'workstream',record_path:`workstream/signal-${i}`,includeRecord:false,fact:`Associated method for signal-${i} workflow.`,created_at:now}),
    ]).flat();
    const created=await pulse.commit({origin:'owner',kind:'owner_revise',summary:'Synthetic evaluation memory',ops});
    if(created.rejected.length)throw new Error('invalid_evaluation_memory');
    let cueHits=0,associationHits=0,intrusions=0;
    for(let i=0;i<8;i++){
      const recalled=memory.recall({query:`signal-${i}`}).hits.map(item=>item.id);
      cueHits+=Number(recalled.includes(`cue-${i}`));associationHits+=Number(recalled.includes(`association-${i}`));
      const unrelated=memory.recall({query:`no_matching_token_${i}`}).hits;intrusions+=Number(unrelated.length>0);
    }
    const turn={conversationId:'synthetic-evidence',requestId:'forgotten-turn'};
    const quote='The synthetic project code is ORCHID.';
    const prepared=memory.planTypedWrite(
      {type:'workstream',fact:'The project code is ORCHID.',meta:{name:'Orchid'}},
      {provenance:'owner',now,turn,evidenceList:[{turn,provenanceOrigin:'owner',role:'owner',quote,start:0,end:quote.length}]},
    );
    if(prepared.action!=='written')throw new Error('invalid_evaluation_write');
    await pulse.commit({origin:'owner',kind:'owner_revise',summary:'Synthetic evidence fixture',ops:prepared.ops});
    await pulse.forget({turns:[turn]});
    let resurrected=0;
    for(let i=0;i<16;i++){
      const replay=memory.planTypedWrite(
        {type:'workstream',fact:`The project code is ORCHID variant ${i}.`,meta:{name:'Orchid'}},
        {provenance:'owner',now:now+i+1,turn,evidenceList:[{turn,provenanceOrigin:'owner',role:'owner',quote,start:0,end:quote.length}]},
      );
      if(replay.action==='written'||replay.action==='dedup_exact'||replay.action==='dedup_near_merged'||replay.action==='dedup_near_refined')resurrected++;
    }
    let state=seed>>>0;
    const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/2**32;};
    const ord=()=>Math.floor(random()*5-2) as Ord;
    const samples:{valence:number;arousal:number;dominance:number}[]=[];
    let boundViolations=0;
    for(let i=0;i<1000;i++){
      now+=3600000;
      const from=emotion.resonate([{valence:random()*2-1,arousal:random()*2-1,dominance:0,weight:1}],now);
      const ops=emotion.appraise({turn:{conversationId:'synthetic-soak',requestId:`${seed}-${i}`},novelty:ord(),agency:ord(),relational:ord(),drives:{competence:ord(),coherence:ord(),connection:ord(),autonomy:ord()},felt:'A synthetic event.',from},now);
      const result=await pulse.commit({origin:'owner',kind:'owner_revise',summary:'Thousand-turn deterministic soak',ops});
      if(result.rejected.length)throw new Error('soak_operation_rejected');
      const mood=emotion.moodAt(now);samples.push(mood);
      boundViolations+=Number([mood.valence,mood.arousal,mood.dominance].some(v=>!Number.isFinite(v)||Math.abs(v)>1));
    }
    const variance=Object.fromEntries((['valence','arousal','dominance'] as const).map(d=>{const mean=samples.reduce((n,s)=>n+s[d],0)/samples.length;return[d,samples.reduce((n,s)=>n+(s[d]-mean)**2,0)/samples.length];}));
    const late=emotion.moodAt(now+365*86400000);
    const db=new DatabaseSync(join(root,'data/modules/emotion/emotion.sqlite'),{readOnly:true});
    const temperament=db.prepare('SELECT valence,arousal,dominance FROM temperament WHERE id=1').get();db.close();
    return{seed,cueHits,cueQueries:8,associationHits,associationQueries:8,intrusions,intrusionQueries:8,resurrected,replayedProposals:16,soakTurns:samples.length,boundViolations,variance,standardDeviation:Object.fromEntries(Object.entries(variance).map(([k,v])=>[k,Math.sqrt(v)])),decayedMood:{valence:late.valence,arousal:late.arousal,dominance:late.dominance},temperament};
  }finally{await core.close();await rm(root,{recursive:true,force:true});}
}
