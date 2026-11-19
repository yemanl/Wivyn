import { sqliteProfile } from './sqlite-profile.js';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance,PerformanceObserver,monitorEventLoopDelay } from 'node:perf_hooks';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { openMemoryStore, memoryTables } from '../../../apps/core/src/modules/memory/store.js';
import { memoryEmbeddings } from '../../../apps/core/src/modules/memory/embeddings.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import { openEmotionStore } from '../../../apps/core/src/modules/emotion/store.js';
import { openSelfStore } from '../../../apps/core/src/modules/self/store.js';
import { QUEUE_SCHEMA } from '../../../apps/core/src/modules/pulse/queue.js';
import { rowParticipant } from '../../../apps/core/src/runtime/mind-rows.js';
import { openMindStore, APPLIED_SCHEMA } from '../../../apps/core/src/runtime/mind-store.js';
import { mindLog, LOG_SCHEMA,KIND_SCHEMA } from '../../../apps/core/src/modules/pulse/log.js';
import { createHash } from 'node:crypto';
const now=1794672000000,dimensions=1536,nodes=10000;
const results:unknown[]=[];const profile=sqliteProfile();
for(const identical of [true]){
 const root=await mkdtemp(join(tmpdir(),'wivyn-weave-bench-'));
 let store=await openMemoryStore(join(root,'memory'),()=>now);
 const journal=await openMindStore(join(root,'pulse/pulse.sqlite'),[LOG_SCHEMA,KIND_SCHEMA,QUEUE_SCHEMA,APPLIED_SCHEMA]);
 const emotion=await openEmotionStore(join(root,'emotion'),()=>now),self=await openSelfStore(join(root,'self'),()=>now);
 const pulse=(await rowParticipant(journal,'pulse',{},()=>now)).participant;
 try{
  const columns=memoryTables.nodes.columns;
  const insert=store.db.prepare(`INSERT INTO nodes(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
  const embed=store.db.prepare('INSERT INTO cue_embeddings VALUES (?,?,?,?,?)');
  let seed=183;
  const rng=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296*2-1;};
  store.db.exec('BEGIN');
  for(let i=0;i<nodes;i++){
   const row=nodeRow(String(i).padStart(5,'0'),{kind:'concept',title:`Synthetic cue ${i}`,when_to_recall:'A shared synthetic topic'});
   insert.run(...columns.map(k=>row[k as keyof typeof row] as string|number|null));
   const vector=Buffer.alloc(dimensions*4);for(let d=0;d<dimensions;d++)vector.writeFloatLE(identical?1/Math.sqrt(dimensions):rng(),d*4);
   const hash=createHash('sha256').update(`${row.title}\n${row.when_to_recall}`).digest();
   embed.run(row.id,'synthetic-1536',dimensions,vector,hash);
  }
  store.db.exec('COMMIT');store.close();store=await openMemoryStore(join(root,'memory'),()=>now);
  const embeddings=await memoryEmbeddings(store),log=mindLog(journal,()=>[store.participant,emotion.participant,self.participant,pulse],()=>now);log.replay();
  for(const single of [false]){
   const cue=embeddings.cues()[0]!;
   if(single){
    const vector=identical?Array.from({length:dimensions},()=>-1/Math.sqrt(dimensions)):(()=>{const bytes=Buffer.from(store.db.prepare('SELECT vector FROM cue_embeddings ORDER BY node_id LIMIT 1 OFFSET 1').get()!.vector as Uint8Array);return Array.from({length:dimensions},(_,d)=>bytes.readFloatLE(d*4));})();
    await embeddings.writeCueVectors({model:'synthetic-1536',values:[{nodeId:cue.nodeId,textHash:cue.textHash,vector}],now},new AbortController().signal);
   }
   let slowest:ReturnType<typeof profile.measure>['timing']|undefined;
   let automaticCheckpointCommits=0,maxAutomaticCheckpointCommitMs=0;
   let slowestCheckpointTransaction:unknown=null;
   const sqlite=[journal,store.db,emotion.db,self.db].map(db=>profile.metadata(db));
   let measuring=true,previous=performance.now(),maxGap=0,commitMax=0,cursorMax=0,changesets=0,operations=0,sources=0;
   const gaps:{start:number;end:number;duration:number}[]=[],gc:{start:number;duration:number}[]=[];
   const gcObserver=new PerformanceObserver(list=>{for(const entry of list.getEntries())gc.push({start:entry.startTime,duration:entry.duration});});gcObserver.observe({entryTypes:['gc']});
   const delay=monitorEventLoopDelay({resolution:1});delay.enable();
   async function observe(){while(measuring){await yieldLoop();const at=performance.now();if(at-previous>maxGap){maxGap=at-previous;gaps.push({start:previous,end:at,duration:at-previous});}previous=at;}}
   const writeCursor=journal.prepare('UPDATE jobs SET phase=?,checkpoint=? WHERE id=?');
   const jobId=`${identical}-${single}`;journal.prepare("INSERT INTO jobs VALUES (?,'embed',NULL,NULL,NULL,?,'running',0,?,?,?)").run(jobId,JSON.stringify({model:'synthetic-1536',cursor:null}),now,now,now);
   const observer=observe(),start=performance.now();
   for await(const batch of embeddings.weaveBatches({model:'synthetic-1536',nodeIds:single?[cue.nodeId]:null,after:null,now,signal:new AbortController().signal})){
    if(batch.ops.length>16)throw new Error('operation_limit');
    if(batch.ops.length){
     const {result:committed,timing}=profile.measure(()=>log.commit({origin:'tool',kind:'memory_remember',summary:'Synthetic bounded cue weave',ops:batch.ops}));
     commitMax=Math.max(commitMax,timing.wallMs);if(!slowest||timing.wallMs>slowest.wallMs)slowest=timing;
     for(const transaction of timing.transactions)if(transaction.automaticCheckpoint){automaticCheckpointCommits++;if(transaction.commitMs>maxAutomaticCheckpointCommitMs){maxAutomaticCheckpointCommitMs=transaction.commitMs;slowestCheckpointTransaction={...transaction,source:batch.cursor,commitWallMs:timing.wallMs};}}
     if(committed.rejected.length)throw new Error('rejected_weave');changesets++;operations+=batch.ops.length;
    }
    const cursorStart=performance.now();writeCursor.run(batch.cursor,JSON.stringify({model:'synthetic-1536',cursor:batch.cursor}),jobId);cursorMax=Math.max(cursorMax,performance.now()-cursorStart);
    sources++;if(!single&&sources%1000===0)console.error(`progress identical=${identical} sources=${sources}/${nodes}`);
   }
   const elapsedMs=performance.now()-start;await yieldLoop();measuring=false;await observer;
   delay.disable();gcObserver.disconnect();
   const worst=gaps.at(-1);
   const result={sqlite,slowestCommit:slowest,automaticCheckpointCommits,maxAutomaticCheckpointCommitMs,slowestCheckpointTransaction,automaticCheckpointTiming:"Automatic checkpoints run inside native COMMIT; only the enclosing call is timed. NOOP frame counters observe work without initiating it. Separate automatic checkpoint duration is unavailable.",maxCursorMs:cursorMax,gc:{count:gc.length,maxMs:Math.max(0,...gc.map(entry=>entry.duration)),overlapWorst:worst?gc.filter(entry=>entry.start<worst.end&&entry.start+entry.duration>worst.start):[]},eventLoopDelay:{maxMs:delay.max/1e6,p50Ms:delay.percentile(50)/1e6,p95Ms:delay.percentile(95)/1e6,p99Ms:delay.percentile(99)/1e6},worstGap:worst,identical,single,nodes,dimensions,elapsedMs,maxEventLoopGapMs:maxGap,maxCommitMs:commitMax,changesets,operations,sources,edges:Number(store.db.prepare("SELECT count(*) AS n FROM edges WHERE kind='similar_cue'").get()!.n),opLimit:16,passes:maxGap<50};results.push(result);console.log(JSON.stringify(result));
  }
 }finally{store.close();emotion.close();self.close();journal.close();await rm(root,{recursive:true,force:true});}
}
await writeFile(process.argv[2]??'/tmp/wivyn-weave.json',JSON.stringify({source:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),machine:{cpu:cpus()[0]!.model,cores:cpus().length,ram:totalmem(),release:release(),node:process.version},benchmarkSourceSha256:createHash('sha256').update(readFileSync(new URL('./weave-attribution.ts',import.meta.url))).update(readFileSync(new URL('./sqlite-profile.ts',import.meta.url))).digest('hex'),method:'Benchmark-only SQLite wrappers; default synchronous/autocheckpoint unchanged, NOOP probes around each transaction, wall/process CPU/native COMMIT timing. 10,000 nodes and 1,536 dense dimensions; only the all-identical full rebuild (80,000 edges), with the original cosine >=0.75/top-eight rule. Warm synthetic SQLite, production planner and journal validation/hash/apply/Merkle digest over memory/emotion/self/pulse participants, plus durable job cursor updates, setImmediate heartbeat including loads/comparisons/commits. No single-node or independent-vector load is run. No models/network or channel directories.',results},null,2)+'\n');
profile.restore();
if(results.some(result=>(result as {passes:boolean}).passes===false))process.exitCode=1;
