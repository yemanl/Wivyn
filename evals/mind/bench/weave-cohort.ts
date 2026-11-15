import { spawnSync } from 'node:child_process';
import { openSync,closeSync,mkdirSync,readFileSync,writeFileSync,existsSync } from 'node:fs';
import { join } from 'node:path';
const directory=process.argv[2]!;const first=Number(process.argv[3]),count=Number(process.argv[4]);
if(!directory||!Number.isInteger(first)||!Number.isInteger(count)||first<1||count<1||first+count>21)throw new Error('invalid_cohort_range');
mkdirSync(directory,{recursive:true});const aggregate=join(directory,'cohort.json');
const runs:unknown[]=existsSync(aggregate)?JSON.parse(readFileSync(aggregate,'utf8')).runs:[];
for(let index=first;index<first+count;index++){
 const path=join(directory,`process-${index}.json`),fd=openSync(join(directory,`process-${index}.log`),'w');
 const child=spawnSync(process.execPath,['--trace-gc','--import','tsx','--conditions=development','evals/mind/bench/weave-attribution.ts',path],{stdio:['ignore',fd,fd]});closeSync(fd);
 if(child.error||!existsSync(path))throw child.error??new Error(`missing_process_result:${index}:${child.status}`);
 const data=JSON.parse(readFileSync(path,'utf8'));const result=data.results[0];
 if(data.results.length!==1||result.nodes!==10000||result.dimensions!==1536||!result.identical||result.single||result.operations!==80000||result.changesets!==10000||result.edges!==80000)throw new Error(`workload_changed:${index}`);
 if(runs.some((run:any)=>run.index===index))throw new Error(`duplicate_process:${index}`);
 runs.push({index,exitStatus:child.status,...data});
 writeFileSync(aggregate,JSON.stringify({method:'Twenty serial independent processes; only identical full rebuild. Every result retained, default FULL synchronous and automatic checkpoint threshold unchanged. GC traces stored separately; automatic checkpoint duration is included in native COMMIT and cannot be isolated by this API.',runs},null,2)+'\n');
 console.log(JSON.stringify({index,elapsedMs:result.elapsedMs,maxGapMs:result.maxEventLoopGapMs,maxCommitMs:result.maxCommitMs,passes:result.passes,slowestTransactions:result.slowestCommit.transactions.map((t:any)=>({phase:t.phase,wallMs:t.wallMs,commitMs:t.commitMs,checkpoint:t.automaticCheckpoint}))}));
}
if(runs.some((run:any)=>run.exitStatus!==0))process.exitCode=1;
