import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir,cpus,release,totalmem } from 'node:os';
import { join } from 'node:path';
import { parseEvalModelEnv,estimateMessageTokens } from '../../../apps/core/src/testing/eval.js';
import { defineModule,BACKGROUND_CONTEXT,type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { mindCompaction,SUMMARIES_SCHEMA,cleanTranscript } from '../../../apps/core/src/modules/pulse/compaction.js';
import { LOG_SCHEMA,KIND_SCHEMA } from '../../../apps/core/src/modules/pulse/log.js';
import { openMindStore } from '../../../apps/core/src/runtime/mind-store.js';
import { liveMeter } from '../live/meter.js';
type HookArgs=Parameters<ReturnType<typeof mindCompaction>['beforeCompact']>;
type HookApi=HookArgs[1];
type Message=HookArgs[0]['messages'][number];
const configured=parseEvalModelEnv(process.env),root=await mkdtemp(join(tmpdir(),'wivyn-compaction-live-'));
const meter=await liveMeter(configured.baseUrl,configured.api);let ctx!:ModuleContext;
const core=await openCore(root,{off:['title','pulse'],extra:[defineModule(c=>({name:'fixture-live-compaction',start(){ctx=c;}}))]});
const db=await openMindStore(join(root,'summaries.sqlite'),[LOG_SCHEMA,KIND_SCHEMA,SUMMARIES_SCHEMA]);
const window=1048576;
const fixtures=[30000,120000,Math.floor(window*0.95)].map(target=>{
 const path=`/synthetic/src/task-${target}.ts`,error=`E_SYNTH_${target}`,next=`node scripts/verify-${target}.js`;
 const source=`Previous checkpoint: Goal fix ${path}; unresolved ${error}; next run ${next}. `;
 const base='Synthetic work records a measured dependency, completed validation and an open question. ';
 const build=(budget:number)=>{
  const messages:Message[]=[];
  const work=base.repeat(Math.ceil(budget*0.8/(48*base.length)));
  const tool=base.repeat(Math.ceil(budget*0.2/(48*base.length)));
  for(let i=0;i<48;i++){
   messages.push({role:'user',content:`Segment ${i}. ${source} ${work} Keep the file path, unresolved error and next command in the checkpoint. <inner>PRIVATE_SENTINEL_${target}</inner>`,timestamp:1000});
   messages.push({role:'toolResult',toolCallId:`tool-${i}`,toolName:'bash',content:[{type:'text',text:tool}],isError:false,timestamp:1000});
  }
  return messages;
 };
 let low=0,high=target*4;
 while(low<high){const mid=Math.ceil((low+high)/2),tokens=build(mid).reduce((sum,m)=>sum+estimateMessageTokens(m),0);if(tokens<=target)low=mid;else high=mid-1;}
 const messages=build(low);

 return {target,path,error,next,messages,estimatedTokens:messages.reduce((sum,m)=>sum+estimateMessageTokens(m),0),cleanBytes:Buffer.byteLength(cleanTranscript(messages))};
});
const output=process.argv[2]??'/tmp/wivyn-compaction-live.json';
const results:unknown[]=[];
try{
 await core.models.save({providers:[{id:'fixture',name:'Live evaluation',baseUrl:meter.baseUrl,api:configured.api,enabled:true,apiKey:configured.key,models:[{id:configured.id,contextWindow:window,maxTokens:8192,reasoning:false,images:false}]}],defaultModel:{provider:'fixture',modelId:configured.id},compaction:{enabled:false,thresholdPercent:85}});
 let sequence=0;
 const run=async(fixture:typeof fixtures[number],phase:string,repeat:number,deadline:number)=>{
  const before=meter.calls.length,start=performance.now();
  const task=++sequence;
  const api={taskId:`live-${task}`,conversationId:task,memo:async()=>undefined} as unknown as HookApi;
  const result=await mindCompaction(db,ctx,deadline).beforeCompact({reason:'manual',messages:fixture.messages,entries:[],firstKept:1 as never},api,BACKGROUND_CONTEXT);
  const elapsedMs=performance.now()-start;
  await new Promise(resolve=>setTimeout(resolve,200));
  const summary=result&&'summary'in result?result.summary:'';
  const row={phase,repeat,target:fixture.target,estimatedSourceTokens:fixture.estimatedTokens,cleanBytes:fixture.cleanBytes,deadlineMs:deadline,elapsedMs,degraded:summary.includes('Checkpoint produced without a model'),retainsPath:summary.includes(fixture.path),retainsError:summary.includes(fixture.error),retainsNext:summary.includes(fixture.next),innerLeaked:summary.includes('PRIVATE_SENTINEL')||summary.includes('<inner>'),calls:meter.calls.slice(before)};
  results.push(row);console.log(JSON.stringify(row));
  await writeFile(output,JSON.stringify({model:configured.id,api:configured.api,contextWindow:window,machine:{cpu:cpus()[0]?.model,ram:totalmem(),release:release(),node:process.version},results},null,2)+'\n');
  return row;
 };
 const calibration=[];
 const fixed=Number(process.argv[3]??0);
 if(!fixed)for(const fixture of fixtures)calibration.push(await run(fixture,'calibration',1,300000));
 if(calibration.some(row=>row.degraded||row.innerLeaked))throw new Error('calibration_failed');
 const deadline=fixed||Math.max(30000,Math.ceil(Math.max(...calibration.map(row=>row.elapsedMs))*1.5/1000)*1000);
 console.log(JSON.stringify({chosenDeadlineMs:deadline,basis:'max of three calibration elapsed times times 1.5, rounded up to seconds, floor 30 seconds'}));
 for(const fixture of fixtures)for(let repeat=1;repeat<=3;repeat++)await run(fixture,'matrix',repeat,deadline);
}finally{db.close();await core.close();await meter.close();await rm(root,{recursive:true,force:true});}
