import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release, arch } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { memoryTables } from '../../../apps/core/src/modules/memory/store.js';
import { bigrams } from '../../../apps/core/src/modules/memory/lexical.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import { mindLog } from '../../../apps/core/src/modules/pulse/log.js';
import type { MindValue } from '../../../apps/core/src/runtime/mind.js';
const now=1794672000000;
const root=await mkdtemp(join(tmpdir(),'wivyn-participant-bench-'));
let ctx!:ModuleContext;
const observer=defineModule(context=>({name:'fixture-benchmark',start(){ctx=context;}}));
const open=(path:string)=>openCore(path,{env:{},now:()=>now,extra:[observer]});
const results=[];
async function seed(path:string,injections:number,full:boolean){
 const initial=await open(path);await initial.close();
 const directory=join(path,'data/modules');
 const pulse=new DatabaseSync(join(directory,'pulse/pulse.sqlite'));
 const injection=pulse.prepare('INSERT INTO injections (conversation_id,request_id,node_ids,tokens,mood,created_at,epoch,mood_written,content) VALUES (?,?,?,?,?,?,?,?,?)');
 pulse.exec('BEGIN');
 for(let i=0;i<injections;i++)injection.run('synthetic',String(i),'[]',240,'{}',now,0,0,'x'.repeat(700));
 pulse.exec('COMMIT');
 if(full){
  const memory=new DatabaseSync(join(directory,'memory/memory.sqlite'));memory.function('cjk_bigrams',{deterministic:true},text=>bigrams(String(text)));
  const columns=memoryTables.nodes.columns;
  const node=memory.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
  const edge=memory.prepare("INSERT INTO edges VALUES (?,?,'relates_to',0.5,?)");
  memory.exec('BEGIN');
  for(let i=0;i<10000;i++){const row=nodeRow(String(i),{title:`Synthetic episode ${i}`,created_at:now});node.run(...columns.map(k=>row[k as keyof typeof row] as string|number|null));}
  for(let i=0;i<10000;i++)for(let j=1;j<=8;j++)edge.run(String(i),String((i+j)%10000),now);
  memory.exec('COMMIT');memory.close();
  const log=mindLog(pulse,()=>[],()=>now);
  for(let i=0;i<50000;i++)log.commit({origin:'owner',kind:'owner_revise',summary:'Synthetic startup log',ops:[]});
  const last=log.records().at(-1)!;
  for(const name of ['memory','emotion','self','pulse']){
   const db=name==='pulse'?pulse:new DatabaseSync(join(directory,`${name}/${name}.sqlite`));
   db.prepare('INSERT INTO applied VALUES (?,?,?,?)').run(last.id,last.seq,now,Buffer.from('historical-fixture'));
   if(db!==pulse)db.close();
  }
  await log.close();
 }
 pulse.close();
}
try{
 for(const size of [0,10000,50000]){
  const path=join(root,`commit-${size}`);await seed(path,size,false);
  const core=await open(path);
  const db=new DatabaseSync(join(path,'data/modules/pulse/pulse.sqlite'));
  const values:number[]=[];
  try{
   for(let i=-100;i<500;i++){
    const turn={conversationId:'synthetic-commit',requestId:String(i)};
    const ops=[...ctx.use('emotion').appraise({turn,from:ctx.use('emotion').moodAt(now),novelty:1,agency:0,relational:0,drives:{competence:1,coherence:0,connection:0,autonomy:0},felt:'Synthetic appraisal'},now),ctx.use('self').proposeOwnerState({energy:0,load:0,mode:'unknown',note:''},turn,now)];
    const before=(db.prepare("SELECT * FROM workspace WHERE conversation_id='synthetic-commit'").get()??null) as MindValue;
    ops.push({module:'pulse',op:'workspace',id:'["synthetic-commit"]',before,after:{conversation_id:'synthetic-commit',scene:`Synthetic scene ${i}`,updated_at:now}});
    const at=performance.now();const result=await ctx.use('pulse').commit({origin:'turn',kind:'introspect',turn,summary:'Synthetic introspection commit',ops});
    const elapsed=performance.now()-at;if(result.rejected.length)throw new Error(JSON.stringify(result.rejected));if(i>=0)values.push(elapsed);
   }
   values.sort((a,b)=>a-b);const result={injections:size,warmup:100,samples:500,p50:values[249],p95:values[474]};results.push(result);console.log(result);
  }finally{db.close();await core.close();}
 }
 const startup=[];
 for(const full of [false,true]){
  const path=join(root,full?'full':'empty');await seed(path,full?50000:0,full);
  let running=true,previous=performance.now(),maxGap=0;
  const heartbeat=(async()=>{while(running){await setImmediate();const at=performance.now();maxGap=Math.max(maxGap,at-previous);previous=at;}})();
  const start=performance.now();const core=await open(path);await core.conversations.list({});const elapsed=performance.now()-start;
  await setImmediate();running=false;await heartbeat;startup.push({full,elapsedMs:elapsed,maxEventLoopGapMs:maxGap});console.log(startup.at(-1));await core.close();
 }
 const result={machine:{cpu:cpus()[0]?.model,cores:cpus().length,memoryGiB:totalmem()/2**30,os:release(),arch:arch(),node:process.version},method:'Warm filesystem; real core, four production participants, synthetic introspection appraisal/self/workspace commit; 100 warmup and 500 measured commits at each injection size. No models/network. Startup opens the real core then calls conversations.list; full fixture: 10k nodes, exactly 80k edges, 50k hash-chain records, 50k injections of 700 bytes. Seeded applied watermarks represent an already reconciled store. setImmediate heartbeat spans startup through first protocol call. Seed and teardown excluded.',results,startup,startupDifferenceMs:startup[1]!.elapsedMs-startup[0]!.elapsedMs,realModelRequests:0};
 await writeFile(process.argv[2]??'/tmp/wivyn-participant.json',JSON.stringify(result,null,2)+'\n');
}finally{await rm(root,{recursive:true,force:true});}
