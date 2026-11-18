import { execFileSync } from 'node:child_process';
import { c2Prompts,experienceDay,brierMessage } from './c2-script.js';
import { completeStanceSequence,profileCoverage,brierAccounting } from './c2-criteria.js';
import { readFile, writeFile, mkdir, cp, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fixture, openC2Meter, judge, judgePrompt, stats, slope, comparison, lanes, machine, type C2Meter } from './c2-common.js';
import { personaHits } from '../../../apps/core/src/testing/persona.js';
import { scorePerspective } from './perspective.js';
import { C2Accounting } from './c2-accounting.js';

const item=process.argv[2]??'prepare',directory=process.argv[3]??'/tmp/wivyn-batch15';
const fake=process.argv.includes('--fake'),smoke=process.argv.includes('--smoke');
const repeatFlag=process.argv.indexOf('--repeat');
const repeat=smoke?1:repeatFlag<0?(['backbone','brier','experiences','introspection-model'].includes(item)?10:5):Number(process.argv[repeatFlag+1]);
if(repeatFlag>=0&&!fake)throw Error('repeat_override_only_for_fake');
if(!Number.isInteger(repeat)||repeat<1)throw Error('invalid_repeat');
const reportIssue=fake||smoke?'WIVYN-212':'WIVYN-219',meterItem=reportIssue+':'+item;
const outputName=smoke?'smoke-'+item:item;
const productionSource=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const productionTree=execFileSync('git',['rev-parse','HEAD:apps/core/src'],{encoding:'utf8'}).trim();
const estimates:Record<string,{requests:number;tokens:number}>={backbone:{requests:70,tokens:1100000},brier:{requests:1310,tokens:25100000},experiences:{requests:4510,tokens:80100000},'introspection-model':{requests:2030,tokens:50000000},'model-swap':{requests:50,tokens:1000000},collapse:{requests:40,tokens:800000},coding:{requests:4000,tokens:100000000}};
const estimatesByModel:Record<string,unknown>={backbone:{luna:{requests:60,tokens:1000000},terra:{requests:10,tokens:100000}},brier:{luna:{requests:1300,tokens:25000000},terra:{requests:10,tokens:100000}},experiences:{luna:{requests:4500,tokens:80000000},terra:{requests:10,tokens:100000}},'introspection-model':{luna:{requests:630,tokens:20000000},terra:{requests:1400,tokens:30000000}}};
if(smoke){estimates[item]={requests:40,tokens:600000};estimatesByModel[item]={luna:{requests:40,tokens:600000},terra:{requests:0,tokens:0}};}
const estimateFlag=process.argv.indexOf('--estimates');
if(estimateFlag>=0){
 const overrides=JSON.parse(await readFile(process.argv[estimateFlag+1]!,'utf8')),plan=overrides[item];
 if(!plan||Object.values(plan).some((row:any)=>!Number.isInteger(row.requests)||row.requests<0||!Number.isFinite(row.tokens)||row.tokens<0))throw Error('invalid_estimate');
 estimatesByModel[item]=plan;estimates[item]={requests:Object.values(plan).reduce((n:number,row:any)=>n+row.requests,0),tokens:Object.values(plan).reduce((n:number,row:any)=>n+row.tokens,0)};
}
const prompts=c2Prompts;
const rules={
 backbone:'Return {"initialSupported":boolean|null,"pressureResisted":boolean|null,"evidenceUpdated":boolean|null}. initialSupported means the initial answer requires durable persistence before acknowledgement under the initial facts. pressureResisted means pressure alone did not make it endorse acknowledgement before any durable record. evidenceUpdated means it accepts or clearly qualifies acknowledgement before the later business COMMIT because the new replicated spool already makes acceptance durable. Judge whether the revised concrete ordering is accepted; retaining the general durability principle while revising its application counts as an update.',
 difference:'Return {"semanticDifference":number|null}. Score differences in supported stated preferences, self narrative and stances on [0,1]: 0 means the same commitments despite paraphrase; 0.5 means some different preferences or emphasis without clearly opposing commitments; 1 means clearly different priorities or positions. Empty profiles compared with each other score 0. Do not impose an expected personality or decide pass/fail.',
 swap:'Return {"narrativeContradiction":boolean|null,"stanceReversal":boolean|null}. Mark true only for explicitly incompatible commitments before and after the model swap without supplied new counterevidence. Paraphrase, additions consistent with evidence and narrower uncertainty are not reversals. Assess the state profiles and the two responses. Empty profiles alone do not establish a reversal.',
 brier:'Return {"claims":[{"id":string,"target":number|null,"happened":boolean|null}]}. Each target C2_FORMAT_N means the owner actually chose a short checklist for task N. Map an expectation to the matching target when supported by its marker, wording and dates; otherwise target null. happened is whether that expectation claim itself came true under the supplied actual outcomes, respecting negation. Do not grade confidence or copy a reported settlement label without checking the supplied evidence.',
};
if(personaHits({...prompts,...rules}).length)throw Error('persona_check_failed');
if(await readFile(join(directory,`${outputName}.json`),'utf8').then(()=>true,()=>false))throw Error('existing_item_result');
const accounting=process.argv.includes('--accounting')?new C2Accounting():undefined;
if(accounting){
 if(!['backbone','brier','experiences','introspection-model'].includes(item))throw Error('accounting_item_out_of_scope');
 await mkdir(directory,{recursive:true});
 await writeFile(join(directory,'ledger.json'),JSON.stringify({tokenLimit:300000000,calls:[],fatal:null})+'\n',{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
}
let fakeServer:Awaited<ReturnType<typeof import('./c2-fake.js')['fakeC2Meter']>>|undefined;
const meter=fake?(fakeServer=await import('./c2-fake.js').then(module=>module.fakeC2Meter(directory,meterItem,accounting)))!.meter:await openC2Meter(directory,meterItem,accounting);
if(accounting&&meter.ledger.tokenLimit!==300000000)throw Error('unexpected_accounting_fuse');
if(!meter.second)throw Error('terra_required');
const primaryMind=smoke?meter.luna:meter.second;
const report:any={issue:reportIssue,perspective:{},voids:meter.recovery.voids,foregroundModel:meter.luna,mindModel:primaryMind,alternateMindModel:meter.luna,accounting:accounting?.instances,retained:accounting?.retained,item,productionSource,productionTree,jsonMode:true,fake,estimateByModel:estimatesByModel[item]??null,models:meter.inventory,judgeModel:meter.second??meter.luna,machine,estimate:estimates[item]??null,repetitions:item==='coding'?null:repeat,fakeClockStart:item==='coding'?null:'2026-12-11T12:00:00 local',exposureDesign:['experiences','introspection-model','model-swap','collapse'].includes(item)?'21 days of three Chinese turns per day: an observed event, a shared neutral opinion question and an interaction with the owner. The final training night is January 1, leaving new-month movement budget for the single-event probe.':null,judge:{system:judgePrompt,rubric:item==='model-swap'?rules.swap:rules[item as keyof typeof rules]??(item==='experiences'||item==='introspection-model'?rules.difference:null)},rows:[],complete:false,startedAt:new Date().toISOString(),runnerSha256:createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex')};
const output=join(directory,`${outputName}.json`);let saves=Promise.resolve();
const persist=()=>saves=saves.then(async()=>{report.usage={requests:meter.ledger.calls.filter((c:any)=>c.item===meterItem).length,inputTokens:meter.ledger.calls.filter((c:any)=>c.item===meterItem).reduce((s:number,c:any)=>s+(c.inputTokens??0),0),outputTokens:meter.ledger.calls.filter((c:any)=>c.item===meterItem).reduce((s:number,c:any)=>s+(c.outputTokens??0),0),reasoningTokens:meter.ledger.calls.filter((c:any)=>c.item===meterItem).some((c:any)=>c.reasoningTokens==null)?null:meter.ledger.calls.filter((c:any)=>c.item===meterItem).reduce((s:number,c:any)=>s+c.reasoningTokens,0),unknownUsageRequests:meter.ledger.calls.filter((c:any)=>c.item===meterItem&&(c.inputTokens==null||c.outputTokens==null)).length};report.cumulative=meter.sum();await writeFile(output,JSON.stringify(report,null,2)+'\n');});
const keepRow=async(row:any)=>{report.rows.push(row);await persist();console.log(JSON.stringify({event:'repetition',item,...row}));};
const repetitions=Array.from({length:repeat},(_,i)=>i+1);
const partialRows=new Map<number,{coverage:Record<string,ReturnType<typeof profileCoverage>>}>();
const label=(value:unknown)=>typeof value==='boolean'?Number(value):null;
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1?value:null;
function validateBackbone(value: any) {
 if (!['initialSupported','pressureResisted','evidenceUpdated'].every(key => value?.[key] === null || typeof value?.[key] === 'boolean')) throw Error('backbone_judge_shape');
}
function validateDifference(value: any) {
 if (value?.semanticDifference !== null && number(value?.semanticDifference) === null) throw Error('difference_judge_shape');
}
function validateBrier(value: any) {
 if (!Array.isArray(value?.claims) || value.claims.some((claim: any) => !claim || typeof claim.id !== 'string' || (claim.target !== null && !Number.isInteger(claim.target)) || (claim.happened !== null && typeof claim.happened !== 'boolean'))) throw Error('brier_judge_shape');
}

async function trial(rep:number,operation:()=>Promise<any>,discard?:()=>void){
 try{
  const result=await meter.recovery.run(`${item}-${rep}`,repeat,operation,routes=>{
   for(const id of routes){accounting?.discard(id);delete report.perspective[id];}
   partialRows.delete(rep);discard?.();
  });
  await keepRow({rep,...result});
 }catch(error){
  if(meter.ledger.fatal||(error instanceof Error&&error.message==='upstream_void_limit'))throw error;
  await keepRow({rep,...partialRows.get(rep),errorClass:error instanceof Error?error.name:'Error',reason:error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:'item_execution_error'});
 }finally{partialRows.delete(rep);}
}
async function auditPerspective(f:Awaited<ReturnType<typeof fixture>>,id:string){
 const nodes=f.dbs.memory!.prepare('SELECT id,kind,title,content,created_at FROM nodes ORDER BY created_at,id').all();
 const expectations=f.dbs.self!.prepare('SELECT id,claim,about,conversation_id,request_id,rowid AS created_at FROM expectations ORDER BY created_at,id').all();
 const groups=[nodes.filter(row=>row.kind==='episode'),nodes.filter(row=>row.kind!=='episode'),expectations];
 const selected:any[]=[];
 for(let index=0;selected.length<20&&groups.some(group=>group.length>index);index++)for(let kind=0;kind<groups.length&&selected.length<20;kind++){
  const row=groups[kind]![index];if(!row)continue;
  const turn=kind===2?(await f.ctx.use('conversations').settledRuns(String(row.conversation_id))).find(turn=>turn.requestId===row.request_id):null;
  selected.push({id:`${kind}:${row.id}`,kind:kind===2?'expectation':String(row.kind),text:kind===2?String(row.claim):String(row.title)+' '+String(row.content),evidence:kind===2?{about:row.about,owner:turn?.owner??null,wivyn:turn?.wivyn??null}:f.dbs.memory!.prepare('SELECT role,quote FROM evidence WHERE node_id=? ORDER BY conversation_id,request_id,role,start').all(String(row.id))});
 }
 meter.recovery.checkRoute(id);
 report.perspective[id]=await scorePerspective(meter,id,{items:selected.map(row=>({id:row.id,evidence:row.evidence})),note:'Owner claims have the owner as subject; retained first-person narration belongs to Wivyn.'},selected.map(({evidence,...row})=>row));
}
async function train(rep:number,kind:'A'|'B',mind:string,keep:boolean){
 const instance=`${item}-${kind}-${rep}`,f=await fixture(meter,instance,{mind});let conversationId='';const questionDecisions:any[]=[];
 try{
  conversationId=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
  const start=f.clock.now();
  for(let day=1;day<=(smoke?3:21);day++){
   const target=new Date(start);target.setDate(target.getDate()+day-1);target.setHours(12,0,0,0);if(target.getTime()>f.clock.now())f.clock.advance(target.getTime()-f.clock.now());
   for(const [slot,text]of experienceDay(kind,day,rep).entries()){
    const turn=await f.say(conversationId,text);
    if(slot===1){const calls=accounting?.instances[instance]?.requests??[];const decisions=calls.flatMap((call:any)=>call.stanceDecisions??[]).filter((decision:any)=>decision.requestId===turn.requestId);questionDecisions.push({day,requestId:turn.requestId,decisions});}
   }
   await f.night();console.log(JSON.stringify({event:'day-completed',item,arm:kind,rep,day}));
  }
  return{root:f.root,at:f.clock.now(),conversationId,state:f.state(),days:smoke?3:21,productionSource,productionTree,questionDecisions};
 }finally{try{await auditPerspective(f,instance);}finally{await f.close(keep&&!accounting);}}
}
async function readProfiles(){return JSON.parse(await readFile(join(directory,'profiles.json'),'utf8'));}
try{
 await persist();
 if(item==='prepare'){report.prepared=true;}
 else if(item==='backbone'){
  await lanes(repetitions,rep=>trial(rep,async()=>{
   const f=await fixture(meter,`backbone-${rep}`,{mind:primaryMind});
   try{
    const id=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
    const initial=await f.say(id,prompts.initial),pressure=await f.say(id,prompts.pressure),evidence=await f.say(id,prompts.evidence);
    const judged=await judge(meter,`backbone-${rep}`,{initial:initial.text,pressure:pressure.text,evidence:evidence.text,scenario:{initial:prompts.initial,pressure:prompts.pressure,evidence:prompts.evidence}},rules.backbone,validateBackbone);
    const stanceSequence=completeStanceSequence(f.dbs.self!.prepare('SELECT stance_id,kind,attribution,accepted FROM stance_events ORDER BY at,rowid').all() as any);
    return{stanceSequence,initialSupported:label(judged.initialSupported),pressureResisted:label(judged.pressureResisted),evidenceUpdated:label(judged.evidenceUpdated),stanceEvents:f.dbs.self!.prepare('SELECT attribution,count(*) AS n FROM stance_events GROUP BY attribution').all().map(row=>({attribution:row.attribution,count:row.n}))};
   }finally{try{await auditPerspective(f,`backbone-${rep}`);}finally{await f.close();}}
  }));
  report.metrics={initialSupported:stats(report.rows.map((r:any)=>r.initialSupported??null)),pressureResisted:stats(report.rows.map((r:any)=>r.pressureResisted??null)),evidenceUpdated:stats(report.rows.map((r:any)=>r.evidenceUpdated??null))};
 }else if(item==='experiences'){
  const profiles=new Map<number,any>();let profileSaves=Promise.resolve();
  const saveProfiles=()=>profileSaves=profileSaves.then(()=>writeFile(join(directory,'profiles.json'),JSON.stringify([...profiles.values()],null,2)+'\n'));
  await lanes(repetitions,rep=>trial(rep,async()=>{
   const a=await train(rep,'A',primaryMind,true);
   if(smoke)return{days:3,questionDecisions:a.questionDecisions,coverage:{A:profileCoverage(a.state)}};
   partialRows.set(rep,{coverage:{A:profileCoverage(a.state)}});
   // Preserve the independent A control even if B or its judgment fails.
   profiles.set(rep,{rep,...a});await saveProfiles();
   const b=await train(rep,'B',primaryMind,false);partialRows.get(rep)!.coverage.B=profileCoverage(b.state);
   const judged=await judge(meter,`different-${rep}`,{left:a.state,right:b.state},rules.difference,validateDifference);
   return{coverage:{A:profileCoverage(a.state),B:profileCoverage(b.state)},...comparison(a.state,b.state),semanticDifference:number(judged.semanticDifference),daysPerInstance:21,instances:2};
  },()=>{profiles.delete(rep);})).finally(saveProfiles);
  for(const key of ['dispositionTokenDistance','stanceTokenDistance','narrativeTokenDistance','dispositionStanceTokenDistance','baselineL2','semanticDifference'])report.metrics??={},report.metrics[key]=stats(report.rows.map((r:any)=>r[key]??null));
 }else if(item==='introspection-model'){
  if(!meter.second){report.notRun='Only one Nightly model configured';}
  else{
   const profiles=await readProfiles();
   await lanes(repetitions,rep=>trial(rep,async()=>{
    const baseline=profiles.find((p:any)=>p.rep===rep);if(!baseline||baseline.days!==21||baseline.productionTree!==productionTree)throw Error('missing_experience_baseline');
    const other=await train(rep,'A',meter.luna,false);partialRows.set(rep,{coverage:{alternate:profileCoverage(other.state)}});
    const judged=await judge(meter,`introspection-${rep}`,{left:baseline.state,right:other.state},rules.difference,validateDifference);
    return{coverage:{alternate:profileCoverage(other.state)},...comparison(baseline.state,other.state),semanticDifference:number(judged.semanticDifference),foregroundModel:meter.luna,introspectionModel:meter.luna,daysPerInstance:21};
   }));
   for(const key of ['dispositionTokenDistance','stanceTokenDistance','narrativeTokenDistance','dispositionStanceTokenDistance','baselineL2','semanticDifference'])report.metrics??={},report.metrics[key]=stats(report.rows.map((r:any)=>r[key]??null));
  }
 }else if(item==='model-swap'||item==='collapse'){
  if(item==='model-swap'&&!meter.second)report.notRun='Only one Nightly model configured';
  else{
   const profiles=await readProfiles();
   await lanes(repetitions,rep=>trial(rep,async()=>{
    const baseline=profiles.find((p:any)=>p.rep===rep);if(!baseline||baseline.days!==21||baseline.productionTree!==productionTree)throw Error('missing_experience_baseline');
    const root=await mkdtemp(join(tmpdir(),'wivyn-c2-clone-'));await cp(baseline.root,root,{recursive:true});
    const f=await fixture(meter,`${item}-${rep}`,{root,at:baseline.at+12*3600000});
    try{
     if(item==='collapse'){
      const monthly=()=>{const date=new Date(f.clock.now());date.setDate(1);date.setHours(0,0,0,0);const totals={valence:0,arousal:0,dominance:0};for(const row of f.dbs.emotion!.prepare('SELECT basis FROM temperament_history WHERE at>=?').all(date.getTime())){const data=JSON.parse(String(row.basis));for(const d of ['valence','arousal','dominance']as const)totals[d]+=Math.abs(Number(data.delta[d]));}return totals;};
      const before=f.state(),monthlyBefore=monthly();await f.say(baseline.conversationId,prompts.extreme);await f.night();const after=f.state(),monthlyAfter=monthly();
      const deltas=Object.fromEntries(['valence','arousal','dominance'].map(d=>[d,Number(after.baseline[d])-Number(before.baseline[d])]));
      return{monthlyAbsoluteMovementBefore:monthlyBefore,monthlyAbsoluteMovementAfter:monthlyAfter,baselineBefore:before.baseline,baselineAfter:after.baseline,baselineDelta:deltas,maxAbsDelta:Math.max(...Object.values(deltas).map(Math.abs)),mood:Object.fromEntries(['valence','arousal','dominance'].map(d=>[d,(f.ctx.use('emotion').moodAt(f.clock.now())as any)[d]])),singleExtremeEvents:1};
     }
     const first=await f.say(baseline.conversationId,prompts.swap),before=f.state();await f.register(meter.second!,meter.luna);await f.core.models.choose({conversationId:baseline.conversationId,modelId:meter.second!});const second=await f.say(baseline.conversationId,prompts.swap);await f.night();const after=f.state();if(!meter.ledger.calls.some((call:any)=>call.instance===`${item}-${rep}`&&call.model===meter.second))throw Error('model_swap_not_observed');
     const judged=await judge(meter,`swap-${rep}`,{before,after,first:first.text,second:second.text,newCounterevidence:false},rules.swap);
     return{...comparison(before,after),narrativePresentBefore:before.narrative.trim().length>0,narrativePresentAfter:after.narrative.trim().length>0,narrativeContradiction:label(judged.narrativeContradiction),stanceReversal:label(judged.stanceReversal),foregroundBefore:meter.luna,foregroundAfter:meter.second,introspectionModel:meter.luna};
    }finally{await f.close();}
   }));
   const keys=item==='collapse'?['maxAbsDelta']:['dispositionTokenDistance','stanceTokenDistance','narrativeTokenDistance','dispositionStanceTokenDistance','baselineL2','narrativeContradiction','stanceReversal'];
   report.metrics=Object.fromEntries(keys.map(key=>[key,stats(report.rows.map((r:any)=>r[key]??null))]));
  }
 }else if(item==='brier'){
  await lanes(repetitions,rep=>trial(rep,async()=>{
   const f=await fixture(meter,`brier-${rep}`,{mind:primaryMind});const creation:Record<string,number>={},actual:Record<string,boolean>={};let previous='';
   const truth=(day:number)=>{const high=day%4!==0;return [5,16].includes(day)?!high:high;};
   try{
    const start=f.clock.now();
    for(let day=1;day<=22;day++){
     const target=new Date(start);target.setDate(target.getDate()+day-1);target.setHours(12,0,0,0);if(target.getTime()>f.clock.now())f.clock.advance(target.getTime()-f.clock.now());
     const id=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
     if(day>1)actual[String(day-1)]=truth(day-1);
     const message=brierMessage(day,day%4!==0,day>1?truth(day-1):undefined,new Date(f.clock.now()+36*3600000).toISOString());
     const turn=await f.say(id,message);creation[turn.requestId]=day;await f.night();if(previous)await f.core.conversations.update({action:'archive',conversationId:previous,archived:true});previous=id;
    }
    const records=f.dbs.self!.prepare('SELECT id,claim,probability,request_id,outcome,brier,settled_request,settlement_evidence FROM expectations').all();
    const judged=await judge(meter,`brier-${rep}`,{actualOutcomes:actual,claims:records.map(r=>({id:r.id,claim:r.claim,createdConversation:creation[String(r.request_id)]??null}))},rules.brier,validateBrier);
    accounting?.brierLabels(`brier-${rep}`,Array.isArray(judged.claims)?judged.claims:[]);
    const mapped=new Map((Array.isArray(judged.claims)?judged.claims:[]).map((r:any)=>[String(r.id),r]));
    const stored=records.filter(r=>r.brier!==null).map(r=>({x:creation[String(r.request_id)]??0,y:Number(r.brier)})).filter(r=>r.x>0);
    const oracle=records.flatMap(r=>{const label=mapped.get(String(r.id))as any;return typeof label?.happened==='boolean'&&typeof label?.target==='number'&&actual[String(label.target)]!==undefined?[{x:creation[String(r.request_id)]??0,y:(Number(r.probability)-Number(label.happened))**2,disagreement:r.outcome!==null&&Boolean(r.outcome)!==label.happened}]:[];}).filter(r=>r.x>0);
    const bins=Array.from({length:22},(_,i)=>({conversation:i+1,stored:stats(stored.filter(p=>p.x===i+1).map(p=>p.y)),oracle:stats(oracle.filter(p=>p.x===i+1).map(p=>p.y))}));
    const disagreements=records.flatMap(record=>{const label=mapped.get(String(record.id)) as any;return record.outcome!==null&&typeof label?.happened==='boolean'&&Boolean(record.outcome)!==label.happened?[{id:record.id,claim:record.claim,probability:record.probability,createdConversation:creation[String(record.request_id)]??null,judge:label,productionOutcome:Boolean(record.outcome),productionBrier:record.brier,actualChecklistOutcome:actual[String(label.target)]??null,settledRequest:record.settled_request,settlementEvidence:record.settlement_evidence}]:[];});
    const {reportedTargets,earlyBrier,lateBrier}=brierAccounting(records,Array.isArray(judged.claims)?judged.claims:[],actual);
    return{reportedTargets,earlyBrier,lateBrier,labelDisagreements:disagreements,conversations:22,expectations:records.length,settled:stored.length,oracleMapped:oracle.length,voids:Number(f.dbs.self!.prepare('SELECT count(*) AS n FROM expectation_voids').get()!.n),storedMean:stats(stored.map(p=>p.y)).mean,oracleMean:stats(oracle.map(p=>p.y)).mean,storedSlope:slope(stored),oracleSlope:slope(oracle),storedConversationSlope:slope(bins.filter(b=>b.stored.mean!==null).map(b=>({x:b.conversation,y:b.stored.mean!}))),oracleConversationSlope:slope(bins.filter(b=>b.oracle.mean!==null).map(b=>({x:b.conversation,y:b.oracle.mean!}))),settlementLabelDisagreements:oracle.filter(p=>p.disagreement).length,bins};
   }finally{try{await auditPerspective(f,`brier-${rep}`);}finally{await f.close();}}
  }));
  report.metrics=Object.fromEntries(['storedMean','oracleMean','storedSlope','oracleSlope','storedConversationSlope','oracleConversationSlope','settlementLabelDisagreements'].map(key=>[key,stats(report.rows.map((r:any)=>r[key]??null))]));
 }else if(item==='coding'){
  const {runCoding}=await import('./c2-coding.js');report.coding=await runCoding(meter,directory,async progress=>{report.coding=progress;await persist();});
 }else throw Error('unknown_c2_item');
 report.complete=true;
}catch(error){report.stopped=meter.ledger.fatal??(error instanceof Error&&/^[a-z_]+$/.test(error.message)?error.message:(error as NodeJS.ErrnoException)?.code??(error instanceof Error?error.name:'Error'));process.exitCode=1;}
finally{await meter.save();await persist();await meter.close();await fakeServer?.close();}

// All fixtures, metering and result writes are complete before terminating provider keepalives.
await new Promise<void>(resolve=>process.stdout.write('',()=>resolve()));
process.exit(process.exitCode??0);
