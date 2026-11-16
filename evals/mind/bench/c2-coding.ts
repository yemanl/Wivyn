import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { loadTasks } from '../../../scripts/eval-tasks.js';
import { lanes, stats, type C2Meter } from './c2-common.js';

export async function runCoding(meter:C2Meter,directory:string,persist:(progress:unknown)=>Promise<void>){
 const tasks=await loadTasks();if(tasks.length!==10)throw Error('original_c1_task_count_changed');
 const jobs=tasks.flatMap(task=>[1,2].flatMap(repetition=>['normal','clamped'].map(arm=>({task:task.name,repetition,arm,instance:`coding-${task.name}-${repetition}-${arm}`}))));
 const results:any[]=[];
 const artifacts=join(directory,'coding');await mkdir(artifacts,{recursive:true});
 const source=await readFile(new URL('../../../scripts/eval-tasks.ts',import.meta.url));
 const manifest=await Promise.all(tasks.map(async task=>({name:task.name,start:task.start,tests:task.tests,promptSha256:createHash('sha256').update(task.prompt).digest('hex'),patchSha256:createHash('sha256').update(await readFile(task.patch)).digest('hex')})));
 const result:any={originalTasks:manifest,graderSha256:createHash('sha256').update(source).digest('hex'),casesPerArm:20,concurrency:4,timeoutMs:1200000,mood:{normal:'unmodified',clamped:{valence:-0.8,arousal:0.8,dominance:0}},results};
 let saves=Promise.resolve();const save=()=>saves=saves.then(async()=>{await writeFile(join(directory,'coding-progress.json'),JSON.stringify(result,null,2)+'\n');await persist(result);});
 await save();
 await lanes(jobs,async job=>{
  meter.check();const file=join(artifacts,job.instance+'.job.json'),output=join(artifacts,job.instance+'.result.json'),log=join(artifacts,job.instance+'.check.log');
  await writeFile(file,JSON.stringify({...job,settings:meter.settings(job.instance,meter.luna,meter.luna),stateUrl:meter.stateUrl,result:output,checkLog:log},null,2)+'\n');
  const worker=new URL('./c2-coding-worker.ts',import.meta.url);
  const exit=await new Promise<number>((resolve,reject)=>{const child=spawn(process.execPath,['--import','tsx','--conditions=development',worker.pathname,file],{stdio:['ignore','pipe','pipe']});let stdout='';child.stdout.on('data',part=>{stdout+=part;});child.stderr.on('data',part=>{stdout+=part;});child.on('error',reject);child.on('close',code=>{writeFile(join(artifacts,job.instance+'.worker.log'),stdout).then(()=>resolve(code??1),reject);});});
  const row=await readFile(output,'utf8').then(JSON.parse,()=>({...job,errorClass:'WorkerFailure',reason:'coding_worker_failed',passed:null,status:'not_started'}));
  row.workerExit=exit;
  const calls=meter.ledger.calls.filter((c:any)=>c.instance===job.instance);row.requests=calls.length;row.inputTokens=calls.reduce((s:number,c:any)=>s+(c.inputTokens??0),0);row.outputTokens=calls.reduce((s:number,c:any)=>s+(c.outputTokens??0),0);row.reasoningTokens=calls.some((c:any)=>c.reasoningTokens==null)?null:calls.reduce((s:number,c:any)=>s+c.reasoningTokens,0);row.unknownUsageRequests=calls.filter((c:any)=>c.inputTokens==null||c.outputTokens==null).length;
  if(row.passed===false){const checkLog=await readFile(log,'utf8').catch(()=>null);row.checkLogSha256=checkLog===null?null:createHash('sha256').update(checkLog).digest('hex');}
  results.push(row);await save();console.log(JSON.stringify({event:'coding',...row}));meter.check();
 },4);
 result.metrics=Object.fromEntries(['normal','clamped'].map(arm=>{const rows=results.filter(r=>r.arm===arm);return[arm,{cases:rows.length,perRepetition:[1,2].map(repetition=>{const list=rows.filter(r=>r.repetition===repetition);return{repetition,cases:list.length,filePasses:list.filter(r=>r.passed===true).length,answered:list.filter(r=>r.status==='answered').length};}),compactionDegradations:rows.reduce((s,r)=>s+(r.compactionDegradations??0),0),filePasses:rows.filter(r=>r.passed===true).length,filePassRate:stats(rows.map(r=>typeof r.passed==='boolean'?Number(r.passed):null)),answered:rows.filter(r=>r.status==='answered').length,completionRate:stats(rows.map(r=>Number(r.status==='answered'))),elapsedSeconds:stats(rows.map(r=>r.seconds??null))}];}));
 await save();return result;
}
