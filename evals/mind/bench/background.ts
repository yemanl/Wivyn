import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { Admissions } from '../../../apps/core/src/modules/conversations/registry.js';
import { introspection } from '../../../apps/core/src/modules/pulse/introspection.js';
import { mindLog } from '../../../apps/core/src/modules/pulse/log.js';
const now=1794672000000;
const results:unknown[]=[];
for(const size of [10,100]){
  const root=await mkdtemp(join(tmpdir(),'wivyn-background-bench-'));
  let ctx!:ModuleContext;
  const extra=[defineModule(c=>({name:'fixture-background',start(){ctx=c;}}))];
  let core=await openCore(root,{now:()=>now,extra});
  let db:DatabaseSync|undefined;
  try{
    const ids=[await core.root()];
    while(ids.length<size)ids.push((await core.conversations.create({conversationId:randomUUID()})).conversationId);
    for(const id of ids){
      const native=await ctx.use('conversations').resolve(id);
      await ctx.harness().commit(async tx=>{
        const ledger=await tx.doc(Admissions,native.id);
        for(let i=0;i<200;i++){
          const requestId=randomUUID(),message=`Synthetic task ${i}: preserve the implementation path and continue the experiment.`;
          const entry=await tx.appendEntry(native.id,{kind:'pi.user',model:[{role:'user',content:message,timestamp:now}]});
          const answer=await tx.appendEntry(native.id,{kind:'pi.assistant',model:[{role:'assistant',content:[{type:'text',text:'Synthetic result.'}],api:'openai-completions',provider:'fixture',model:'fixture',usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop',timestamp:now}]});
          await tx.createSubmission({conversationId:native.id,requestId,type:'input',status:'done',entry:entry.id,answer:answer.id});
          ledger.requests.push({requestId,message});
        }
      },BACKGROUND_CONTEXT);
    }
    await core.close();
    core=await openCore(root,{now:()=>now,extra});
    db=new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
    db.exec("UPDATE jobs SET state='done'");
    const conversations=ctx.use('conversations');
    let reads=0;
    const original=conversations.settledRuns;
    conversations.settledRuns=async id=>{reads++;return original(id);};
    const idleStart=performance.now();
    if(size===100)await pause(60000);
    const idleMs=performance.now()-idleStart,idleReads=reads;
    const runs=await original(ids[0]!);
    const models=ctx.use('models'),complete=models.complete;
    let modelMs=0;
    models.complete=async()=>{const start=performance.now();const result=JSON.stringify({scene:'Synthetic benchmark',appraisal:null,episodes:[],facts:[],stances:[],expectations:[],settled:[],ownerState:null,concerns:[],used:[]});modelMs+=performance.now()-start;return result;};
    const handler=introspection(db,ctx,mindLog(db,()=>ctx.contributions('pulse.participant'),()=>now));
    const samples:number[]=[];
    for(let i=-10;i<50;i++){
      const run={...runs.at(-1)!,requestId:randomUUID()};
      const beforeModel=modelMs,start=performance.now();
      await handler.run({id:randomUUID(),kind:'introspect',conversationId:ids[0]!,runs:[run],signal:new AbortController().signal,checkpoint(){}});
      const duration=performance.now()-start-(modelMs-beforeModel);
      if(i>=0)samples.push(duration);
    }
    models.complete=complete;
    samples.sort((a,b)=>a-b);
    results.push({conversations:size,turnsEach:200,idleMs:size===100?idleMs:null,idleHistoryReads:size===100?idleReads:null,warmup:10,samples:50,nonModelMs:{p50:samples[24],p95:samples[47]},method:'Actual introspection handler, real SQLite journal and participant application, model completion replaced by deterministic JSON; measured completion time subtracted. Idle counts settledRuns calls after startup, no new turns.'});
    console.log(JSON.stringify(results.at(-1)));
  }finally{db?.close();await core.close();await rm(root,{recursive:true,force:true});}
}
await writeFile(process.argv[2]??'/tmp/background.json',JSON.stringify({machine:{cpu:cpus()[0]!.model,cores:cpus().length,ram:totalmem(),release:release(),node:process.version},results},null,2)+'\n');
