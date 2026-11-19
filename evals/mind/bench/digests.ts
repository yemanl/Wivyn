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
const now=1794672000000;
const root=await mkdtemp(join(tmpdir(),'wivyn-digests-bench-'));
let ctx!:ModuleContext;
let startupDigests:Record<string,number>={};
const observer=defineModule(context=>({name:'fixture-benchmark',start(){ctx=context;startupDigests={};for(const participant of ctx.contributions('pulse.participant')){const check=participant.checkDigest?.bind(participant);if(check)participant.checkDigest=async initial=>{const at=performance.now();const result=await check(initial);if(initial)startupDigests[participant.name]=performance.now()-at;return result;};}}}));
const open=(path:string)=>openCore(path,{env:{},now:()=>now,extra:[observer]});
const digestTimings:Record<string,number>[]=[];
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
  for(let i=0;i<50000;i++){const row=nodeRow(String(i),{title:`Synthetic episode ${i}`,created_at:now});node.run(...columns.map(k=>row[k as keyof typeof row] as string|number|null));}
  for(let i=0;i<10000;i++)for(let j=1;j<=8;j++)edge.run(String(i),String((i+j)%50000),now);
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
 const startup=[];
 for(const full of [false,true]){
  const path=join(root,full?'full':'empty');await seed(path,full?50000:0,full);
  let running=true,previous=performance.now(),maxGap=0;
  const heartbeat=(async()=>{while(running){await setImmediate();const at=performance.now();maxGap=Math.max(maxGap,at-previous);previous=at;}})();
  const start=performance.now();const core=await open(path);await core.conversations.list({});const elapsed=performance.now()-start;
  await setImmediate();const startupGap=maxGap;
  const readyStart=performance.now();await ctx.use('pulse').whenReady();const treeReadyMs=performance.now()-start,backgroundWaitMs=performance.now()-readyStart;running=false;await heartbeat;
  const timings:Record<string,number>={full:Number(full)};for(const participant of ctx.contributions('pulse.participant')){const at=performance.now();await participant.checkDigest?.();timings[participant.name]=performance.now()-at;}digestTimings.push(timings);
  startup.push({full,elapsedMs:elapsed,treeReadyMs,backgroundWaitMs,startupDigests:{...startupDigests},maxEventLoopGapMs:startupGap,maxThroughTreeGapMs:maxGap});console.log(startup.at(-1));await core.close();
 }
 const result={machine:{cpu:cpus()[0]?.model,cores:cpus().length,memoryGiB:totalmem()/2**30,os:release(),arch:arch(),node:process.version},method:'Warm filesystem; real core, four production participants. No models/network. Startup opens the real core then calls conversations.list; full fixture: 50k nodes, exactly 80k edges, 50k hash-chain records, 50k injections of 700 bytes. Seeded applied watermarks represent an already reconciled store. setImmediate heartbeat spans startup through first protocol call. Seed and teardown excluded.',digestTimings,startup,startupDifferenceMs:startup[1]!.elapsedMs-startup[0]!.elapsedMs,realModelRequests:0};
 await writeFile(process.argv[2]??'/tmp/wivyn-digests.json',JSON.stringify(result,null,2)+'\n');
 if(result.startupDifferenceMs>=1000||startup.some(row=>row.maxEventLoopGapMs>=50))process.exitCode=1;
}finally{await rm(root,{recursive:true,force:true});}
