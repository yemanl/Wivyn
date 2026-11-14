import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir,cpus,release } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { openCore } from '../apps/core/src/testing/core.js';
import { parseEvalModelEnv,validateOffModules } from '../apps/core/src/testing/eval.js';
import { liveMeter } from '../evals/mind/live/meter.js';
import { FILES,TURNS } from './cache-fixture.js';
const {values}=parseArgs({options:{isolated:{type:'boolean'},off:{type:'string'},output:{type:'string'},timeout:{type:'string',default:'5'}}});
const configured=parseEvalModelEnv(process.env),off=validateOffModules(values.off),meter=await liveMeter(configured.baseUrl,configured.api);
for(const key of Object.keys(process.env))if(key.startsWith('WIVYN_MODEL_')||['WIVYN_CHANNEL','WIVYN_DATA_DIRECTORY','WIVYN_OFF'].includes(key))delete process.env[key];
const root=await mkdtemp(join(tmpdir(),'wivyn-cache-isolated-')),project=join(root,'fruit-ledger');
const output=values.output??join('.evals',`cache-isolated-${new Date().toISOString().replaceAll(':','-')}.json`);
await mkdir(join(output,'..'),{recursive:true});
for(const [path,content]of Object.entries(FILES)){await mkdir(join(project,path,'..'),{recursive:true});await writeFile(join(project,path),content);}
process.env.WIVYN_HOME=join(root,'home');
const core=await openCore(root,{off,env:{WIVYN_MODEL_ENABLED:'1',WIVYN_MODEL_API:configured.api,WIVYN_MODEL_BASE_URL:meter.baseUrl,WIVYN_MODEL_ID:configured.id,WIVYN_MODEL_API_KEY:configured.key}});
const readings:unknown[]=[];
try{
 const id=(await core.conversations.create({conversationId:randomUUID(),cwd:project})).conversationId;
 for(const [index,message]of TURNS.entries()){
  const start=performance.now(),before=meter.calls.length;
  await core.conversations.submit({schemaVersion:1,conversationId:id,requestId:randomUUID(),message});
  const deadline=Date.now()+Number(values.timeout)*60000;
  let snapshot=await core.conversations.snapshot({conversationId:id});
  while(snapshot.turns.some(turn=>turn.status==='pending')&&Date.now()<deadline){await pause(200);snapshot=await core.conversations.snapshot({conversationId:id});}
  const status=snapshot.turns.at(-1)!.status;
  if(status==='pending')await core.conversations.cancel({conversationId:id,requestId:snapshot.turns.at(-1)!.requestId});
  await pause(100);
  const usage=meter.calls.slice(before).filter(call=>call.kind==='conversation').at(-1);
  const input=usage?.inputTokens===null||usage?.inputTokens===undefined?null:configured.api==='anthropic-messages'?usage.inputTokens+(usage.cacheRead??0)+(usage.cacheWrite??0):usage.inputTokens;
  const row={turn:index+1,status,elapsedMs:performance.now()-start,context:input,cacheRead:usage?.cacheRead??null,cacheWrite:usage?.cacheWrite??null,share:input&&usage?.cacheRead!==null&&usage?.cacheRead!==undefined?usage.cacheRead/input:null};
  readings.push(row);console.log(JSON.stringify(row));
  if(status!=='answered')break;
 }
}finally{
 await core.close();await pause(100);await meter.close();
 const rows=readings as {share:number|null}[],shares=rows.slice(1).flatMap(row=>row.share===null?[]:[row.share]);
 await writeFile(output,JSON.stringify({model:configured.id,api:configured.api,off,workload:'WIVYN-121 unchanged FILES/TURNS, isolated real core protocol instead of installed GUI',machine:{cpu:cpus()[0]?.model,release:release(),node:process.version},meanFromSecond:shares.length?shares.reduce((a,b)=>a+b,0)/shares.length:null,readings,calls:meter.calls},null,2)+'\n');
 await rm(root,{recursive:true,force:true});
}
