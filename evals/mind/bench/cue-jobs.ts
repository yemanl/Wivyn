import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir,cpus,totalmem,release } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { QUEUE_SCHEMA } from '../../../apps/core/src/modules/pulse/queue.js';
import { CUE_JOB_INDEX_SCHEMA,LATEST_CUE_JOB_SQL } from '../../../apps/core/src/modules/pulse/embeddings.js';
const root=await mkdtemp(join(tmpdir(),'wivyn-cue-job-bench-')),db=new DatabaseSync(join(root,'pulse.sqlite'));
try{
 db.exec('PRAGMA journal_mode=WAL');db.exec(QUEUE_SCHEMA);
 db.prepare("INSERT INTO jobs VALUES ('cue','embed',NULL,NULL,NULL,?,'done',0,1000,1000,1000)").run(JSON.stringify({model:'fixture',stage:'weave',full:true,changed:[],cursor:'node-last',complete:true}));
 db.exec(`WITH RECURSIVE sequence(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM sequence WHERE i<100000)
 INSERT INTO jobs SELECT 'turn-'||i,'introspect','synthetic',i,NULL,'{"entries":[],"tokens":0}','done',0,1000,1000,1000 FROM sequence;`);
 function measure(){
  const query=db.prepare(LATEST_CUE_JOB_SQL),samples:number[]=[];
  for(let i=-10;i<100;i++){const start=performance.now();const row=query.get();const elapsed=performance.now()-start;assert.equal(row!.model,'fixture');if(i>=0)samples.push(elapsed);}
  samples.sort((a,b)=>a-b);
  return {p50:samples[49],p95:samples[94],plan:db.prepare('EXPLAIN QUERY PLAN '+LATEST_CUE_JOB_SQL).all().map(row=>String(row.detail))};
 }
 const before=measure(),indexStart=performance.now();db.exec(CUE_JOB_INDEX_SCHEMA);const indexBuildMs=performance.now()-indexStart,after=measure();
 assert.ok(after.plan.some(line=>line.includes('jobs_kind')));
 const result={machine:{cpu:cpus()[0]!.model,cores:cpus().length,ram:totalmem(),release:release(),node:process.version},fixture:{oldestCompletedCueTask:1,newerCompletedIntrospectionTasks:100000,warmup:10,samples:100,units:'milliseconds'},method:'Same temporary WAL database, warm filesystem, sequential before/after index. Production query and appended index SQL imported directly. Seed, index construction and assertions are outside query timing. Allocation/GC included. No core channel or model request.',sql:LATEST_CUE_JOB_SQL,before,indexBuildMs,after};
 await writeFile(process.argv[2]??'/tmp/cue-jobs.json',JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
}finally{db.close();await rm(root,{recursive:true,force:true});}
