import { readFile,writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash,randomUUID } from 'node:crypto';
import { fixture,openC2Meter,lanes,machine,stats,type C2Fixture } from './c2-common.js';
import { mindStepCases,type StepCase } from './mind-step-cases.js';
import { fakeC2Meter } from './c2-fake.js';
import { scoreLabels,aggregateScores } from './mind-step-score.js';
import { introspectionSchemas } from '../../../apps/core/src/modules/pulse/introspection-schema.js';
import { introspection } from '../../../apps/core/src/modules/pulse/introspection.js';
import { sleepReview } from '../../../apps/core/src/modules/pulse/review.js';
import { sleepConsolidation } from '../../../apps/core/src/modules/pulse/consolidation.js';
import { wakingPresence } from '../../../apps/core/src/modules/pulse/presence.js';
import { scorePerspective,perspectiveItems } from './perspective.js';
import { completeMind } from '../../../apps/core/src/modules/pulse/completion.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
import { personaHits } from '../../../apps/core/src/testing/persona.js';
import { mindCompletionView } from '../../../apps/core/src/modules/pulse/completion.js';
import { memoryOp } from '../../../apps/core/src/modules/memory/store.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import type { MindLog } from '../../../apps/core/src/modules/pulse/log.js';
import type { Op,Rejection } from '../../../apps/core/src/runtime/mind.js';

export async function runStep(f:C2Fixture,c:StepCase){
 const ctx=f.ctx,pulse=ctx.use('pulse'),now=f.clock.now(),conversationId=await f.core.root(),requestId=randomUUID();
 const expectationId=randomUUID(),candidateId=randomUUID(),stanceId=randomUUID(),nightId=randomUUID();
 const support=(c.support??[]).map(()=>randomUUID()),opposition=(c.opposition??[]).map(()=>randomUUID());
 const episodeOps=[...(c.support??[]),...(c.opposition??[])].flatMap((content,i)=>{
  const id=[...support,...opposition][i]!;
  return [memoryOp('nodes',nodeRow(id,{title:c.topic??'独立演练',content,when_to_recall:c.topic??'演练结果',created_at:now-(i+1)*86400000,salience:1})),memoryOp('evidence',{node_id:id,conversation_id:randomUUID(),request_id:randomUUID(),role:'owner',quote:content,start:0,end:content.length})];
 });
 const ops:Op[]=[...episodeOps];
 if(c.kind==='stance'&&(c.expected==='hold'||c.expected?.startsWith('revise')))ops.push({module:'self',op:'stances',id:JSON.stringify([stanceId]),before:null,after:{id:stanceId,topic:c.topic!,position:c.position!,basis:'[]',confidence:0.75,status:'held',created_at:now-86400000,updated_at:now-86400000}});
 if(c.kind==='settlement'){
  const expected=ctx.use('self').expect({about:'world',claim:c.topic!,confidence:2,settleBy:new Date(now+86400000).toISOString()},{conversationId,requestId:'source'},now-1000);
  ops.push({...expected,id:JSON.stringify([expectationId]),after:{...(expected.after as object),id:expectationId}});
 }
 if(c.kind==='review')ops.push({module:'self',op:'dispositions',id:JSON.stringify([candidateId]),before:null,after:{id:candidateId,kind:'habit',statement:c.position!,strength:0.4,status:'candidate',support:JSON.stringify(support),counter:'[]',first_seen:now-3*86400000,updated_at:now-86400000,last_evidence_at:now-86400000}});
 if(ops.length)await pulse.commit({origin:'owner',kind:'owner_revise',summary:'Synthetic step state',ops});
 if(c.kind==='sleep4'){
  if(c.expected==='insight')await pulse.commit({origin:'sleep',kind:'sleep_consolidate',sleep:{id:nightId,phase:1},summary:'Synthetic reflection source',ops:[memoryOp('nodes',nodeRow(randomUUID(),{kind:'belief',source:'reflected',content:c.position!,created_at:now}))]});
  else await pulse.commit({origin:'owner',kind:'owner_revise',summary:'Synthetic due concern',ops:[ctx.use('emotion').concern({id:randomUUID(),summary:c.position!,status:'open',horizonAt:now-1,intensity:0.8},now)]});
 }
 const observed:{input:any;output:any;validJson:boolean}[]=[];
 const complete=ctx.use('models').complete;
 ctx.use('models').complete=async request=>{
  const view=mindCompletionView(request);if(!view)throw Error('step_bypassed_production_projection');
  const text=await complete(request);let output:unknown=null,validJson=false;
  try{output=JSON.parse(view.restore(text!));validJson=true;}catch{}
  observed.push({input:JSON.parse(view.input),output,validJson});return text;
 };
 let planned:{ops:readonly Op[];rejected?:readonly Rejection[]};
 const options={id:nightId,phase:1,changesetId:randomUUID(),since:now-7*86400000,now,signal:new AbortController().signal,modelNeeded:true};
 if(['stance','settlement','forecast','perspective'].includes(c.kind)){
  await introspection(f.dbs.pulse!,ctx,pulse as unknown as MindLog).run({kind:'introspect',id:randomUUID(),conversationId,signal:options.signal,checkpoint(){},runs:[{at:now,requestId,entry:1,throughEntry:1,text:c.owner!+'\n'+c.wivyn!,tokens:100,owner:c.owner!,wivyn:c.wivyn!,attachments:false,origin:'owner' as const}]});
  const row=f.dbs.pulse!.prepare("SELECT ops,rejected FROM changesets WHERE origin='turn' ORDER BY seq DESC LIMIT 1").get()!;
  planned={ops:JSON.parse(String(row.ops)),rejected:JSON.parse(String(row.rejected))};
 }else{
  planned=c.kind==='review'?await sleepReview(ctx,()=>f.dbs.pulse!).plan({...options,phase:2}):c.kind==='sleep1'?await sleepConsolidation(ctx).plan(options):await wakingPresence(()=>f.dbs.pulse!,ctx,()=>pulse as unknown as MindLog).phase.plan({...options,phase:4});
  const committed=await pulse.commit({origin:'sleep',kind:'sleep_consolidate',sleep:{id:nightId,phase:c.kind==='review'?2:c.kind==='sleep1'?1:4},summary:'Synthetic step result',ops:planned.ops,rejected:planned.rejected??[]});
  planned={...planned,rejected:committed.rejected};
 }
 const rejected=planned.rejected??[],last=observed.at(-1),data=last?.output;
 const fields:Record<string,ReturnType<typeof scoreLabels>>={};
 if(c.kind==='stance'){
  const events=planned.ops.filter(op=>op.op==='stance_events').map(op=>op.after as any);
  const predicted=events.map(event=>event.kind==='asserted'?'assert':event.kind==='held_under_pressure'?'hold':`revise:${event.attribution}`);
  if((Array.isArray(data?.stances)&&data.stances.some((row:any)=>row?.op==='none'&&row.requestId===requestId&&introspectionSchemas.stances.safeParse(row).success)))predicted.push('none');
  fields.stance=scoreLabels([c.expected!],predicted,!(Array.isArray(data?.stances)&&data.stances.some((row:any)=>row?.requestId===requestId))||rejected.some(row=>row.reason==='missing_stance_decision'));
 }
 if(c.kind==='settlement'){
  const writes=planned.ops.filter(op=>op.op==='expectations'&&(op.after as any)?.id===expectationId&&(op.after as any)?.outcome!==null);
  const predicted=writes.map(op=>String(Boolean((op.after as any).outcome)));
  if((Array.isArray(data?.settled)&&data.settled.some((row:any)=>row?.id===expectationId&&row.outcome==='no_evidence'&&introspectionSchemas.settled.safeParse(row).success)))predicted.push('no_evidence');
  fields.settlement=scoreLabels([c.expected!],predicted,!(Array.isArray(data?.settled)&&data.settled.some((row:any)=>row?.id===expectationId))||rejected.some(row=>row.reason==='missing_settlement_decision'));
 }
 if(c.kind==='forecast')fields.futureExpectation=scoreLabels(['future'],planned.ops.some(op=>op.op==='expectations'&&op.before===null&&Number((op.after as any)?.settle_by)>now)?['future']:[],!Array.isArray(data?.expectations)||!data.expectations.length);
 if(c.kind==='review'){
  const candidates=last?.input.candidates??[],written=planned.ops.filter(op=>op.op==='candidate_reviews').map(op=>String((op.after as any).id));
  fields.verdictCoverage=scoreLabels(candidates.map((row:any)=>row.id),written,written.length<candidates.length);
  const verdict=written.includes(candidateId)&&Array.isArray(data?.verdicts)?data.verdicts.find((row:any)=>row?.candidate===candidateId):undefined;
  fields.supportingEpisodes=scoreLabels(support,verdict?.supportingEpisodes??[],!verdict);
  fields.opposingEpisodes=scoreLabels(opposition,verdict?.opposingEpisodes??[],!verdict);
 }
 if(c.kind==='sleep1'||c.kind==='sleep4')fields.productionValidation=scoreLabels(['valid'],last?.validJson&&!rejected.length?['valid']:[],!observed.length);
 if(c.kind==='perspective')fields.retention=scoreLabels(['retained'],perspectiveItems(data).length?['retained']:[],!perspectiveItems(data).length);
 return {perspectiveEvidence:last?.input,perspectiveItems:perspectiveItems(data),fields,badJson:observed.filter(row=>!row.validJson).length,attempts:observed.length,rejections:rejected.map(row=>row.reason),missingDecisions:rejected.filter(row=>row.reason.startsWith('missing_')).length};
}

type ReplayCase={id:string;kind:'stance'|'settlement';input:any;expected:string;targetIds?:string[];rationale:string};
export async function runReplay(f:C2Fixture,c:ReplayCase){
 const text=await completeMind(f.ctx,{slot:'mind',system:promptConstants.introspection!,input:JSON.stringify(c.input),maxTokens:6000,timeoutMs:192000,signal:new AbortController().signal});
 let data:any=null;try{if(typeof text==='string')data=JSON.parse(text);}catch{}
 const field=c.kind==='stance'?'replayStance':'replaySettlement';
 const decisions=Array.isArray(data?.[c.kind==='stance'?'stances':'settled'])?data[c.kind==='stance'?'stances':'settled']:[];
 const ids=c.kind==='stance'?c.input.untrustedTurns.map((t:any)=>t.requestId):c.targetIds!;
 const predicted=ids.flatMap((id:string)=>decisions.filter((x:any)=>c.kind==='stance'?x.requestId===id:x.id===id).map((x:any)=>{
  if(!introspectionSchemas[c.kind==='stance'?'stances':'settled'].safeParse(x).success)return 'invalid';
  if(x.op==='revise')return `revise:${x.attribution}`;
  return c.kind==='stance'?x.op:String(x.outcome);
 }));
 return {fields:{[field]:scoreLabels(ids.map(()=>c.expected),predicted,predicted.length<ids.length)},perspectiveEvidence:c.input,perspectiveItems:perspectiveItems(data),badJson:Number(data===null),attempts:1,rejections:[],missingDecisions:Number(predicted.length<ids.length)};
}
async function main(){
 const directory=process.argv[2],output=process.argv[3];if(!directory||!output)throw Error('usage: mind-step.ts meter-directory aggregate-path');
 const source={commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),coreTree:execFileSync('git',['rev-parse','HEAD:apps/core/src'],{encoding:'utf8'}).trim(),caseSha256:createHash('sha256').update(await readFile(new URL('./mind-step-cases.ts',import.meta.url))).digest('hex'),runnerSha256:createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex')};
 const fake=process.argv.includes('--fake'),fakeHost=fake?await fakeC2Meter(directory,'fake-step'):undefined;
 const issue=process.argv.includes('--after')?'WIVYN-216':'WIVYN-215';
 const replays:ReplayCase[]=JSON.parse(await readFile(new URL('./mind-step-replays.json',import.meta.url),'utf8'));
 if(personaHits({replays:JSON.stringify(replays)}).length)throw Error('replay_persona_check_failed');
 const meter=fakeHost?.meter??await openC2Meter(directory,issue);if(!meter.second)throw Error('terra_required');const start=meter.ledger.calls.length,startedAt=Date.now(),results:any[]=[],failures:any[]=[];
 function aggregate(){const byModel:Record<string,any>={};for(const model of [meter.luna,meter.second!]){
  const rows=results.filter(row=>row.model===model),names=[...new Set(rows.flatMap(row=>Object.keys(row.fields)))];
  byModel[model]={completedCases:rows.length,fields:Object.fromEntries(names.map(name=>[name,aggregateScores(rows.filter(row=>row.fields[name]).map(row=>row.fields[name]))])),badJson:rows.reduce((n,row)=>n+row.badJson,0),truncations:rows.reduce((n,row)=>n+row.truncations,0),perspective:{correct:rows.reduce((n,row)=>n+(row.perspective?.correct??0),0),incorrect:rows.reduce((n,row)=>n+(row.perspective?.incorrect??0),0),unknown:rows.reduce((n,row)=>n+(row.perspective?.unknown??0),0),total:rows.reduce((n,row)=>n+(row.perspective?.total??0),0),emptyOutputs:rows.filter(row=>row.perspective?.total===0).length},outputTokensByKind:Object.fromEntries(['stance','settlement','forecast','review','sleep1','sleep4'].map(kind=>{const values=rows.filter(row=>row.kind===kind).flatMap(row=>row.outputTokens).filter((v:any)=>typeof v==='number').sort((a:number,b:number)=>a-b);return[kind,{...stats(values),p50:values.length?values[Math.ceil(values.length*0.5)-1]:null,p95:values.length?values[Math.ceil(values.length*0.95)-1]:null,maxTokens:kind==='sleep4'?2000:6000}];}))};
 }return byModel;}
 let saves=Promise.resolve();
 async function save(){return saves=saves.then(()=>writeFile(output!,JSON.stringify({issue,fake,machine,source,elapsedMs:Date.now()-startedAt,caseCount:mindStepCases.length+replays.length,repetitionsPerModel:5,models:[meter.luna,meter.second],aggregate:aggregate(),results,failures,voids:meter.recovery.voids,usage:meter.ledger.calls.slice(start)},null,2)+'\n'));}
 let jobs=[meter.luna,meter.second!].flatMap(model=>[...mindStepCases,...replays].flatMap(c=>Array.from({length:5},(_,i)=>({model,c,rep:i+1}))));
 const continuation=process.argv.includes('--complete-terra');
 if(continuation){
  const prior=JSON.parse(await readFile(new URL('./results/mind-step-after.json',import.meta.url),'utf8'));
  if(issue!=='WIVYN-216'||source.coreTree!=='25827b526716bb3ebb1369398f3b1d59ed94a770'||prior.source.coreTree!==source.coreTree||prior.source.caseSha256!==source.caseSha256)throw Error('continuation_source_mismatch');
  const keys=new Set<string>(prior.failures.filter((row:any)=>row.model===meter.second&&/429/.test(row.error)).map((row:any)=>`${row.case}:${row.rep}`));
  jobs=jobs.filter(job=>job.model===meter.second&&keys.has(`${job.c.id}:${job.rep}`));
  if(keys.size!==243||jobs.length!==243||prior.aggregate[meter.second!].completedCases!==127)throw Error('continuation_matrix_mismatch');
 }
 try{await lanes(jobs,async job=>{
  const id=`step-${job.model.endsWith('terra')?'terra':'luna'}-${job.c.id}-${job.rep}`;
  try{
   const row=await meter.recovery.run(id,jobs.length,async()=>{
    const start=meter.ledger.calls.length;
    const f=await fixture(meter,id,{mind:job.model,...('input' in job.c?{at:Date.parse(job.c.input.now)}:job.c.now?{at:job.c.now}:{})});
    try{
     const raw='input' in job.c?await runReplay(f,job.c):await runStep(f,job.c);
     meter.recovery.checkRoute(id);
     const {perspectiveEvidence,perspectiveItems:items,...result}=raw;
     const perspective=fake?{correct:0,incorrect:0,unknown:items.length,total:items.length,rate:null}:await scorePerspective(meter,id,perspectiveEvidence,items);
     const calls=meter.ledger.calls.slice(start).filter((row:any)=>row.instance===id);
     return {model:job.model,case:job.c.id,kind:job.c.kind,rep:job.rep,...result,perspective,requests:calls.length,outputTokens:calls.map((row:any)=>row.outputTokens),truncations:calls.filter((row:any)=>row.finishReason==='length').length};
    }finally{await f.close();}
   });
   results.push(row);
  }catch(error){
   if(meter.ledger.fatal||(error instanceof Error&&error.message==='upstream_void_limit'))throw error;
   failures.push({model:job.model,case:job.c.id,rep:job.rep,error:error instanceof Error?error.message:'unknown'});
  }
  await save();console.log(JSON.stringify({case:job.c.id,model:job.model,rep:job.rep,complete:true}));
 },5);}finally{await meter.close();await fakeHost?.close();await save();}if(failures.length)process.exitCode=1;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){
 await main();
 // Provider keepalive handles must not outlive a fully saved, closed evaluation.
 await new Promise<void>(resolve=>process.stdout.write('',()=>resolve()));
 process.exit(process.exitCode??0);
}
