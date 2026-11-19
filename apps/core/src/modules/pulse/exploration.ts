import { modelInput } from './model-input.js';
import { explorationObservation } from './exploration-observation.js';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { UsageDoc, LiveDoc, type Conversation, type UsageState, type GenerationHooks } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { localDay } from '../../runtime/local-day.js';
import { transaction } from '../../runtime/mind-store.js';
import type { MindValue } from '../../runtime/mind.js';
import type { MindLog } from './log.js';
import type { MindJobHandler } from './queue.js';
import { promptConstants } from './prompts.js';
export const EXPLORATION_SCHEMA=`CREATE TABLE budget(day TEXT PRIMARY KEY,tokens INTEGER NOT NULL CHECK(tokens>=0));
CREATE TABLE exploration_runs(job_id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,request_id TEXT,tokens INTEGER NOT NULL,usage_cursor INTEGER NOT NULL,token_limit INTEGER NOT NULL,started_at INTEGER NOT NULL);
CREATE TABLE exploration_responses(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,tokens INTEGER NOT NULL);
CREATE INDEX exploration_responses_conversation ON exploration_responses(conversation_id);`;
const sumUsage=(state:UsageState|undefined)=>state?Object.values(state.models).concat(Object.values(state.tools)).reduce((sum,usage)=>sum+usage.totalTokens,0):0;
export function mindExploration(db:DatabaseSync,ctx:ModuleContext,log:MindLog,idle:()=>boolean){
 const observations=explorationObservation(db,ctx,log);
 let activeJob:string|undefined,activeId:string|undefined;
 let active:Conversation|undefined,stopReason:'owner'|'budget'|'stop'|undefined,abort:Promise<void>|undefined,unsubscribe=()=>{},stopped=false;
 const settings=()=>{const row=db.prepare('SELECT * FROM exploration_settings WHERE id=1').get();return {perRun:Number(row?.per_run_tokens??80000),daily:Number(row?.daily_tokens??300000)};};
 const spent=()=>Number(db.prepare('SELECT tokens FROM budget WHERE day=?').get(localDay(ctx.now()).date)?.tokens??0);
 const canRun=()=>idle()&&!db.prepare("SELECT 1 FROM sleeps WHERE state IN ('sleeping','rolling_back')").get();
 function stop(reason:typeof stopReason){
  if(!active||stopReason)return;
  stopReason=reason;abort=active.abort(context);
  void abort.catch(()=>{});
 }
 async function usage(conversationId:string){
  const conversations=ctx.use('conversations'),ids=[conversationId,...await conversations.childrenOf(conversationId)];
  let tokens=0;
  for(const id of ids){const handle=await conversations.resolve(id);tokens+=sumUsage(await ctx.harness().snapshot(UsageDoc,handle.id,context));}
  const terminal=Number(db.prepare('SELECT coalesce(sum(tokens),0) AS tokens FROM exploration_responses WHERE conversation_id=?').get(conversationId)!.tokens);
  return Math.max(tokens,terminal);
 }
 function charge(jobId:string,total:number){
  const row=db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(jobId)!;
  const delta=Math.max(0,total-Number(row.usage_cursor));
  if(delta)transaction(db,()=>{
   db.prepare('INSERT INTO budget VALUES (?,?) ON CONFLICT(day) DO UPDATE SET tokens=tokens+excluded.tokens').run(localDay(ctx.now()).date,delta);
   db.prepare('UPDATE exploration_runs SET tokens=tokens+?,usage_cursor=? WHERE job_id=?').run(delta,total,jobId);
  });
  return Number(row.tokens)+delta;
 }
 async function state(id:string,status:'open'|'exploring'|'answered',conversationId?:string){
  const before=db.prepare('SELECT * FROM curiosities WHERE id=?').get(id);
  if(!before||before.status==='dropped'||before.status==='answered')return;
  const exploration=conversationId??before.exploration as string|null;
  if(before.status===status&&before.exploration===exploration)return;
  const result=await log.commit({origin:'explore',kind:`curiosity_${status}`,summary:`Curiosity ${status}`,ops:[{module:'pulse',op:'curiosities',id:JSON.stringify([id]),before:before as MindValue,after:{...before,status,exploration,updated_at:ctx.now()} as MindValue}]});
  if(result.rejected.length)throw new Error('curiosity_change_rejected');
 }
 function scan(){
  if(stopped||!canRun())return;
  for(const row of db.prepare(`SELECT c.id AS changeset_id,json_extract(c.sleep_data,'$.curiosity') AS curiosity FROM changesets c JOIN sleeps s ON s.id=c.sleep_id JOIN curiosities q ON q.id=json_extract(c.sleep_data,'$.curiosity') WHERE c.sleep_phase=4 AND s.state='completed' AND q.status IN ('open','exploring') AND NOT EXISTS(SELECT 1 FROM changesets r WHERE r.reverts=c.id) ORDER BY c.seq`).all()){
   const id=`explore:${row.changeset_id}`;
   db.prepare("INSERT OR IGNORE INTO jobs VALUES (?,'explore',NULL,NULL,NULL,?,'pending',0,?,?,?)").run(id,JSON.stringify({curiosity:String(row.curiosity)}),ctx.now(),ctx.now(),ctx.now());
  }
 }
 const handler:MindJobHandler={kind:'explore',async run(job){
  const checkpoint=db.prepare('SELECT checkpoint FROM jobs WHERE id=?').get(job.id);
  const curiosityId=String((JSON.parse(String(checkpoint?.checkpoint)) as {curiosity:string}).curiosity);
  let curiosity=db.prepare('SELECT * FROM curiosities WHERE id=?').get(curiosityId);
  if(!curiosity||!['open','exploring'].includes(String(curiosity.status)))return;
  if(!canRun())return {paused:true};
  let run=db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(job.id);
  const limits=settings();
  if(run&&Number(run.tokens)>=Number(run.token_limit))return;
  if(spent()>=limits.daily){db.prepare('UPDATE jobs SET not_before=? WHERE id=?').run(localDay(ctx.now()).nextStart,job.id);return {paused:true};}
  if(ctx.use('models').readiness()!=='ready')throw new Error('exploration_model_unavailable');
  job.signal.throwIfAborted();
  const cwd=resolve(ctx.directory,'../../sandbox',curiosityId);
  // Curiosity IDs are code-generated, but a direct database edit must not turn the fixed cwd into a different root.
  if(join(resolve(ctx.directory,'../../sandbox'),curiosityId)!==cwd||curiosityId.includes('/')||curiosityId.includes('\\')||curiosityId==='.'||curiosityId==='..')throw new Error('invalid_curiosity_id');
  await mkdir(cwd,{recursive:true,mode:0o700});
  const registered=await ctx.use('conversations').workspaces();
  const existing=registered.find(row=>row.conversationId===curiosity!.exploration&&row.origin==='pulse');
  const conversationId=existing?.conversationId??(run?String(run.conversation_id):randomUUID());
  const handle=await ctx.use('conversations').exploration({conversationId,cwd,title:String(curiosity.question)});
  if(!run){
   const cursor=await usage(conversationId);
   db.prepare('INSERT INTO exploration_runs VALUES (?,?,NULL,0,?,?,?)').run(job.id,conversationId,cursor,limits.perRun,ctx.now());
   run=db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(job.id)!;
  }
  if(charge(job.id,await usage(conversationId))>=Number(run.token_limit))return;
  if(!canRun()||spent()>=limits.daily)return {paused:true};
  await state(curiosityId,'exploring',conversationId);
  stopReason=undefined;abort=undefined;active=handle;activeJob=job.id;activeId=conversationId;
  let monitoring=Promise.resolve(),timer:ReturnType<typeof setInterval>|undefined;
  const monitor=()=>{monitoring=monitoring.then(async()=>{if(active!==handle)return;if(charge(job.id,await usage(conversationId))>=Number(run!.token_limit))stop('budget');}).catch(()=>{stop('stop');});return monitoring;};
  const onAbort=()=>stop('stop');job.signal.addEventListener('abort',onAbort,{once:true});
  let answered=false;
  try{
   // Persist the next admission identity before the native submission, then reuse a still-pending admission after a crash.
   const prior=run.request_id?(await ctx.use('conversations').turns(conversationId)).find(turn=>turn.requestId===run!.request_id):undefined;
   const requestId=prior?.status==='pending'?String(run.request_id):randomUUID();
   db.prepare('UPDATE exploration_runs SET request_id=? WHERE job_id=?').run(requestId,job.id);
   const message=`${promptConstants.exploration}\n${modelInput({question:curiosity.question,sandbox:cwd,remainingTokens:Math.max(0,Number(run.token_limit)-Number(run.tokens))},ctx.now())}`;
   timer=setInterval(()=>{void monitor();},25);timer.unref();
   job.signal.throwIfAborted();
   if(!canRun())stop('owner');
   if(stopReason)return {paused:true};
   await observations.begin(job.id,conversationId,requestId,cwd);
   job.signal.throwIfAborted();if(stopReason)return {paused:true};
   const submission=await ctx.use('conversations').appendExploration({conversationId,requestId,message});
   const outcome=await submission.wait(context);
   await monitor();await abort;
   if(stopReason==='owner'||stopReason==='stop')return {paused:true};
   if(stopReason==='budget')return;
   if(outcome.status!=='done')throw new Error('exploration_run_failed');
   answered=true;
  }finally{
   if(timer)clearInterval(timer);await monitoring;await abort;
   charge(job.id,await usage(conversationId));
   active=undefined;activeJob=undefined;activeId=undefined;job.signal.removeEventListener('abort',onAbort);
   await observations.finish(job.id);
   await state(curiosityId,answered?'answered':'open',conversationId);
  }
 }};
 const beforeRequest:GenerationHooks['beforeRequest']=async(_request,api)=>{
  const conversations=ctx.use('conversations'),root=await conversations.rootOf(api.conversationId);
  if(!root||(await conversations.workspaces()).find(row=>row.conversationId===root)?.origin!=='pulse'||(await conversations.activeTurnOf(api.conversationId))?.origin!=='pulse')return undefined;
  // Recovered durable tasks must rejoin the idle scheduler before making another provider request.
  if(!active||activeId!==root||!activeJob||stopReason)throw new Error('exploration_not_scheduled');
  const row=db.prepare('SELECT token_limit FROM exploration_runs WHERE job_id=?').get(activeJob)!;
  if(charge(activeJob,await usage(root))>=Number(row.token_limit)){stop('budget');throw new Error('exploration_run_budget');}
  return undefined;
 };
 const afterResponse:GenerationHooks['afterResponse']=async(message,api)=>{
  if(!active||!activeJob||!activeId||await ctx.use('conversations').rootOf(api.conversationId)!==activeId||(await ctx.use('conversations').activeTurnOf(api.conversationId))?.origin!=='pulse')return;
  const live=await ctx.harness().snapshot(LiveDoc,api.conversationId,context);
  // Persist terminal spend before abort can prevent Pi Durable from placing the response entry.
  db.prepare('INSERT OR IGNORE INTO exploration_responses VALUES (?,?,?)').run(JSON.stringify([api.taskId,live?.generation?.attempt??1]),activeId,message.usage.totalTokens);
  const row=db.prepare('SELECT * FROM exploration_runs WHERE job_id=?').get(activeJob)!;
  if(charge(activeJob,await usage(activeId))>=Number(row.token_limit))stop('budget');
 };
 return {handler,scan,beforeRequest,afterResponse,
  async start(){
   unsubscribe=ctx.use('conversations').onWorking((_id,working,activity)=>{if(working&&(activity?.ownerMessage||activity?.origin!=='pulse'))stop('owner');});
   // Pending pulse work belongs to this scheduler, never to generic conversation recovery.
   for(const row of await ctx.use('conversations').workspaces())if(row.origin==='pulse'){
    const handle=await ctx.use('conversations').resolve(row.conversationId);await handle.abort(context);
    for(const run of db.prepare('SELECT job_id FROM exploration_runs WHERE conversation_id=?').all(row.conversationId))charge(String(run.job_id),await usage(row.conversationId));
   }
   await observations.recover();
   for(const row of db.prepare("SELECT id FROM curiosities WHERE status='exploring'").all())await state(String(row.id),'open');
  },async stop(){stopped=true;unsubscribe();stop('stop');await abort;},
 };
}
