import { mkdir, mkdtemp, rm, stat, writeFile, readFile, chmod, realpath } from 'node:fs/promises';
import { tmpdir, cpus, release, totalmem } from 'node:os';
import { join, delimiter } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import * as protocol from '@wivyn/protocol';
import { openRuntime } from '../../../apps/core/src/runtime/runtime.js';
import { builtInModules } from '../../../apps/core/src/modules/index.js';
import { defineModule, type ModuleContext, type ModuleFactory } from '../../../apps/core/src/runtime/module.js';
import { gateway, streamed, chunk, toolCalls, type TestCore } from '../../../apps/core/src/testing/core.js';
import { MIND_TIMEOUT_MS } from '../../../apps/core/src/modules/pulse/completion.js';
import { COMPACTION_TIMEOUT_MS } from '../../../apps/core/src/modules/pulse/compaction.js';
import { MindClock, ScriptedOwner, type OwnerStep } from '../owner.js';
import { aggregateSoak, serializeAggregate, usageSummary } from './soak-results.js';

const seed=189, output=process.argv[2]??'/tmp/wivyn-heavy-soak.json';
const labels=['A','B','C','D','E','F'] as const;
const runnerSha256=createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex');
const dimensions=['valence','arousal','dominance'] as const;
const percentile=(values:number[],fraction:number)=>[...values].sort((a,b)=>a-b)[Math.max(0,Math.ceil(values.length*fraction)-1)]??null;
const textOf=(value:unknown):string=>typeof value==='string'?value:Array.isArray(value)?value.map(block=>textOf(block?.text??block?.content??'')).join('\n'):'';
const clock=new MindClock(new Date(2026,8,1,8).getTime());
const startDate=new Date(clock.now());
const root=await mkdtemp(join(tmpdir(),'synthetic-heavy-lifecycle-'));
const projectDirectory=join(root,'synthetic-project'),gitTrace=join(root,'git-status-codes.txt'),gitBin=join(root,'bin');
const realGit=execFileSync('/usr/bin/which',['git'],{encoding:'utf8'}).trim();
const baselineHead=execFileSync(realGit,['rev-parse','HEAD'],{encoding:'utf8'}).trim();
await mkdir(projectDirectory);await mkdir(gitBin);
const canonicalProjectDirectory=await realpath(projectDirectory);
execFileSync(realGit,['init','-q',projectDirectory]);
await writeFile(join(projectDirectory,'README.md'),'# Synthetic queue project\nAll work here is generated evaluation data.\n');
execFileSync(realGit,['add','README.md'],{cwd:projectDirectory});
execFileSync(realGit,['-c','user.name=Synthetic fixture','-c','user.email=fixture@example.invalid','commit','-q','-m','Synthetic initial state'],{cwd:projectDirectory});
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
await writeFile(join(gitBin,'git'),['#!/bin/sh',`${quote(realGit)} "$@"`,'code=$?','case " $* " in',` *" status "*) printf '%s\\n' "$code" >> ${quote(gitTrace)} ;;`,'esac','exit "$code"',''].join('\n'));
await chmod(join(gitBin,'git'),0o755);
const originalPath=process.env.PATH;process.env.PATH=gitBin+delimiter+(originalPath??'');
let ctx!:ModuleContext,core!:TestCore,owner!:HeavyOwner,day=0,batch=0,window='A',turn=0,offlineUntil=0;
let lastConversationId='';const windows:Record<string,string>={};
let mindSequence=0,requestSequence=0,crossEligible=0,crossSeen=0;
const timings:number[][]=Array.from({length:121},()=>[]);
const usage:{day:number;kind:string;input:number;output:number;fault:string|null}[]=[];
const operations:any[]=[];
const compactions:{task:string;day:number;elapsedMs:number;degraded:boolean}[]=[];
let completedProjectObservations=0,ownerTurns=0;
const comparableObservations=new Set<string>();
const snapshots:any[]=[];
let dbs:Record<string,DatabaseSync>={};
// The real working notification avoids re-projecting every historical long answer on every poll.
class HeavyOwner extends ScriptedOwner {
 private activeId='';
 override async run(script:readonly OwnerStep[]){
  for(const step of script){
   if(step.action!=='say'){
    await super.run([step]);
    if(step.action==='new'||step.action==='select'||step.action==='attach')this.activeId=(await this.core.conversations.list({})).selectedConversationId!;
    continue;
   }
   let completed=false;
   const unsubscribe=ctx.use('conversations').onWorking((id,working)=>{if(id===this.activeId&&!working)completed=true;});
   try{
    await this.core.conversations.submit({schemaVersion:1,conversationId:this.activeId,requestId:randomUUID(),message:step.text,...step.files?{files:step.files}:{}});
    ownerTurns++;
    for(let attempt=0;!completed&&attempt<400;attempt++)await new Promise(resolve=>setTimeout(resolve,25));
    if(!completed)throw Error('Submission did not settle.');
   }finally{unsubscribe();}
   await this.drain();
  }
  return this.snapshots;
 }
}
const originalPrepare=DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare=function(sql:string){
 const statement=originalPrepare.call(this,sql);
 if(sql==='SELECT * FROM exploration_observations WHERE job_id=?'){
  const get=statement.get.bind(statement);
  statement.get=(...args:any[])=>{const row=get(...args);if(row){const before=JSON.parse(String(row.before_json));if(before[canonicalProjectDirectory]?.hash)comparableObservations.add(String(row.job_id));}return row;};
 }
 if(sql==='DELETE FROM exploration_observations WHERE job_id=?'){
  const run=statement.run.bind(statement);
  statement.run=(...args:any[])=>{const result=run(...args);if(result.changes&&comparableObservations.delete(String(args[0])))completedProjectObservations++;return result;};
 }
 return statement;
};
const observedFactory=(factory:ModuleFactory):ModuleFactory=>async moduleContext=>{
 const module=await factory(moduleContext),input=module.contributes?.['conversations.input'];
 if(module.name!=='pulse'||!input)return module;
 const hooks=module.hooks?.map(registration=>{
  const handlers=registration.handlers as any,original=handlers.beforeCompact;
  if(!original)return registration;
  return {...registration,handlers:{...handlers,beforeCompact:async(...args:any[])=>{
   const start=performance.now();const result=await original(...args);
   compactions.push({task:String(args[1].taskId),day,elapsedMs:performance.now()-start,degraded:!result||!('summary'in result)||result.summary.includes('Checkpoint produced without a model')});return result;
  }}};
 });
 return {...module,...hooks?{hooks}:{},contributes:{...module.contributes,'conversations.input':async args=>{
  const started=performance.now();const result=await input(args);timings[day]!.push(performance.now()-started);
  if(args.message.includes('Window B')){
   const source=dbs.pulse?.prepare('SELECT scene FROM workspace WHERE conversation_id=?').get(windows.A!);
   if(source?.scene){crossEligible++;if(result.some(block=>block.type==='text'&&block.text.match(/<window\b[^>]*>[^<]*<\/window>/g)?.some(line=>line.includes(`id="${windows.A}"`)&&line.includes('Window A'))))crossSeen++;}
  }
  return result;
 }}};
};
async function openObserved(){
 await mkdir(join(root,'home'),{recursive:true});
 const host=await openRuntime({home:join(root,'home'),dataDirectory:join(root,'data'),now:clock.now,off:['title'],modules:[...builtInModules({env:{}}).map(observedFactory),defineModule(c=>({name:'fixture-soak-observation',start(){ctx=c;}}))]});
 const transport={call:(module:string,method:string,input:unknown)=>host.call({module,method,input}),on:()=>()=>{}};
 const clients=Object.fromEntries(Object.entries(protocol).flatMap(([key,contract])=>contract&&typeof contract==='object'&&'name'in contract&&'methods'in contract&&'events'in contract?[[key,protocol.createClient(contract as never,()=>transport)]]:[]));
 return {...clients,host,events:[],root:async()=>((await (clients.conversations as TestCore['conversations']).list({})).conversations[0]!.conversationId),close:()=>host.close()} as unknown as TestCore;
}
function openReaders(){dbs=Object.fromEntries(['memory','emotion','self','pulse'].map(name=>[name,new DatabaseSync(join(root,`data/modules/${name}/${name}.sqlite`),{readOnly:true})]));}
function closeReaders(){for(const db of Object.values(dbs))db.close();dbs={};}
const count=(module:string,sql:string)=>Number(dbs[module]!.prepare(sql).get()!.n);
function advanceTo(at:number){if(at<clock.now())throw Error('scenario_clock_would_reverse');clock.advance(at-clock.now());}
const evidence=(t:any,role:'owner'|'wivyn'='owner')=>[{requestId:t.requestId,role,text:role==='owner'?t.owner:t.wivyn}];
function introspect(data:any){
 const last=data.untrustedTurns.at(-1),raw=last.owner||last.wivyn,match=raw.match(/Window ([A-F])/),label=match?.[1]??'sandbox';
 const quiet=day%10===0,sign=(Math.floor((day+seed)/4)%2?1:-1),injected=data.injectedNodes??[];
 const quote=evidence(last,last.owner?'owner':'wivyn');
 return {scene:`Window ${label}: synthetic queue verification on day ${day}.`,appraisal:quiet?null:{novelty:day===50?2:1,agency:sign,relational:sign,drives:{competence:sign,coherence:sign,connection:-sign,autonomy:sign},felt:'I noticed the synthetic verification result.'},
  episodes:quiet?[]:[{title:`Day ${day} Window ${label} batch ${batch}`,content:`I verified the synthetic queue during Day ${day} Window ${label} batch ${batch}.`,whenToRecall:'Synthetic queue verification',triggers:['synthetic queue','verification'],evidence:quote}],
  facts:quiet?[]:[{op:'add',kind:'procedure',title:`Queue check ${day}-${label}-${batch}`,content:'I check durable queue acknowledgements after the write commits.',whenToRecall:'Checking a synthetic queue',source:last.owner?'told':'observed',confidence:2,evidence:quote,links:injected.slice(0,2).map((node:any)=>({to:node.id,kind:'relates_to'}))}],
  stances:!quiet&&label!=='sandbox'&&!data.stances.some((s:any)=>s.topic===`Queue policy ${label}`)?[{op:'assert',topic:`Queue policy ${label}`,position:'I prefer reversible queue changes supported by verification.',evidence:quote}]:[],
  expectations:!quiet&&label==='A'&&batch===0?[{about:'world',claim:day%5===0?'Deferred synthetic verification':'The synthetic verification will settle.',confidence:2,settleBy:new Date(clock.now()+86400000).toISOString()}]:[],
  settled:(data.pendingExpectations??[]).filter((e:any)=>!e.claim.startsWith('Deferred')).map((e:any)=>({id:e.id,outcome:day%3!==0,evidence:quote})),
  ownerState:quiet?null:{energy:sign,load:-sign,mode:'delivering',note:'Synthetic owner task.'},
  concerns:!quiet&&label==='A'&&batch===0?[{op:'open',summary:`Review synthetic verification ${day}`,whenToSurface:'verification',horizonAt:new Date(clock.now()+3600000).toISOString()}]:[],
  curiosities:!quiet&&label==='A'&&batch===0?[{question:`How does synthetic queue recovery differ on day ${day}?`,intensity:3}]:[],used:injected.slice(0,3).map((node:any)=>node.id)};
}
function consolidate(data:any){
 const distinct=new Map<string,any>();
 for(const episode of data.episodes??[]){const label=episode.content.match(/Window ([A-F])/)?.[1]??episode.id; if(!distinct.has(label))distinct.set(label,episode);}
 const support=[...distinct.values()].slice(0,2).map(e=>e.id);
 return {reflections:support.length<2?[]:[{op:'add',kind:'belief',title:`Synthetic recovery pattern ${day}`,content:'I observed verified queue recovery across independent synthetic windows.',whenToRecall:'Synthetic queue recovery pattern',confidence:2,episodes:support,triggers:['queue recovery'],links:[]}]};
}
function review(data:any){
 const candidates=data.candidates??[],existing=candidates.find((row:any)=>row.statement==='I check synthetic queue recovery before relying on an acknowledgement.');
 const fresh=candidates.find((c:any)=>!data.state.dispositions.some((row:any)=>row.id===c.id)&&data.episodes.some((e:any)=>e.id===c.id));
 const candidate=existing?candidates.find((c:any)=>c.id===existing.id):fresh;
 const ids=data.episodes.map((e:any)=>e.id),support=[...new Set([...(candidate?.support??[]),...(fresh?.support??[])])];
 const drop=!!existing&&day%9===0;
 const freshIds=(fresh?.support??[]).filter((id:string)=>ids.includes(id));
 const summary=[...new Set([...support,...freshIds])];
 return {verdicts:candidates.map((c:any)=>({candidate:c.id,decision:drop&&c.id===existing?.id?'drop':'keep',supportingEpisodes:summary.filter((id:string)=>ids.includes(id)),opposingEpisodes:[]})),
  dispositions:candidate&&support.length&&!drop?[{candidate:candidate.id,kind:'habit',statement:'I check synthetic queue recovery before relying on an acknowledgement.',episodes:support}]:[],
  autobiography:freshIds.length?[{candidate:fresh.id,text:'I verified a synthetic queue result with the owner.',episodes:freshIds}]:[],
  relationshipEvents:freshIds.length?[{candidate:fresh.id,kind:'shared_win',text:'We checked a synthetic result together.',episodes:freshIds,impact:{trust:1,ease:day%2?1:-1,resonance:0}}]:[],beliefs:[],narrative:summary.length?'I remember checking synthetic queue recovery.':'',relationshipSummary:summary.length?'We have checked synthetic verification results together.':'',summaryEpisodes:summary};
}
let emptySourceNights=0,emptySourceSilent=0;const sourceDays=new Map<number,boolean>();
function waking(data:any){
 const curiosity=data.curiosities?.[0]??null;
 const worthy=(data.insights??[]).length>0||(data.concerns??[]).some((c:any)=>c.intensity>=0.6||c.horizonAt!==null&&c.horizonAt<=clock.now())||curiosity?.intensity>=0.6;
 sourceDays.set(day,Boolean(sourceDays.get(day)||worthy));
 return {concerns:(data.concerns??[]).map((c:any)=>({id:c.id,status:'resolved'})),curiosity:curiosity?.id??null,presence:curiosity?.intensity>=0.6?{text:'I have a synthetic queue recovery question to examine.',source:{kind:'curiosity',id:curiosity.id}}:null};
}
function withUsage(body:string,input:number,output:number){return body.replace('data: [DONE]',`data: ${JSON.stringify({id:'soak',object:'chat.completion.chunk',created:1,model:'offline',choices:[],usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output}})}\n\ndata: [DONE]`);}
const server=await gateway((body,response)=>{
 requestSequence++;const serialized=JSON.stringify(body.messages),system=body.messages.filter(m=>m.role==='system'||m.role==='developer').map(m=>textOf(m.content)).join('\n');
 const user=[...body.messages].reverse().find(m=>m.role==='user');let data:any;try{data=JSON.parse(textOf(user?.content));}catch{}
 const kind=data?.untrustedTurns?'introspection':system.includes('I reconsider episodes')?'sleep1':system.includes('I examine candidate dispositions')?'sleep2':system.includes('I sort unresolved concerns')?'sleep4':system.includes('Summarize a conversation so work can continue')?'compaction':serialized.includes('I am exploring one unresolved question')?'exploration':'foreground';
 const input=Math.ceil(serialized.length/4);let fault:string|null=null;
 if(clock.now()<offlineUntil)fault='offline';
 else if(['introspection','sleep1','sleep2','sleep4'].includes(kind)){
  mindSequence++;if(mindSequence%97===0)fault='timeout';else if(mindSequence%43===0)fault='length';else if(mindSequence%31===0)fault='bad_json';
 }
 let answer:string;
 if(kind==='introspection')answer=JSON.stringify(introspect(data));
 else if(kind==='sleep1')answer=JSON.stringify(consolidate(data));
 else if(kind==='sleep2')answer=JSON.stringify(review(data));
 else if(kind==='sleep4')answer=JSON.stringify(waking(data));
 else if(kind==='compaction')answer='Goal: verify the synthetic queue. Constraints and preferences: keep changes reversible. Progress: checks recorded. Key decisions: acknowledge after durable commit. Next steps: verify recovery. Critical context: synthetic fixture.';
 else if(kind==='exploration')answer='I observed a synthetic sandbox verification result.';
 else answer=`I verified the synthetic queue result for Day ${day} Window ${window} batch ${batch} turn ${turn}.`+(window==='F'?' '+('synthetic durable queue recovery record '.repeat(400)):'');
 if(fault==='bad_json')answer='{';
 const outputTokens=Math.ceil(answer.length/4);usage.push({day,kind,input:fault==='offline'||fault==='timeout'?0:input,output:fault==='offline'||fault==='timeout'?0:outputTokens,fault});
 if(fault==='offline'||fault==='timeout'){response.writeHead(fault==='offline'?503:408);response.end(JSON.stringify({error:{message:`Synthetic ${fault}`,type:'synthetic_transport'}}));return;}
 response.writeHead(200,{'Content-Type':'text/event-stream'});
 if(fault==='length'){response.end(withUsage(chunk({role:'assistant',content:'{"partial":'})+chunk({},'length')+'data: [DONE]\n\n',input,3));return;}
 if(kind==='exploration'&&body.messages.at(-1)?.role==='user'){response.end(withUsage(toolCalls({id:`sandbox-${requestSequence}`,name:'write',arguments:{path:'verification.txt',content:'Synthetic sandbox verification.'}}),input,20));return;}
 response.end(withUsage(streamed(answer),input,outputTokens));
});
const settings={providers:[{id:'fixture',name:'Synthetic soak',api:'openai-completions' as const,baseUrl:`http://127.0.0.1:${server.port}/v1`,enabled:true,apiKey:'synthetic-soak-key',models:[{id:'offline',contextWindow:300000,maxTokens:16384,reasoning:true,images:false}]}],defaultModel:{provider:'fixture',modelId:'offline'},compaction:{enabled:true,thresholdPercent:85 as const}};
const allRanges:Record<string,{min:number;max:number;sum:number;squares:number;n:number}>={};
function observeRange(key:string,value:number){const r=allRanges[key]??={min:value,max:value,sum:0,squares:0,n:0};r.min=Math.min(r.min,value);r.max=Math.max(r.max,value);r.sum+=value;r.squares+=value*value;r.n++;}
const dateTarget=(offset:number,hour:number)=>{const d=new Date(startDate);d.setDate(d.getDate()+offset);d.setHours(hour,0,0,0);return d.getTime();};
async function drainNight(){
 for(let attempt=0;attempt<100;attempt++){
  await ctx.use('pulse').drainDue();
  const pending=count('pulse',"SELECT count(*) AS n FROM jobs WHERE state IN ('pending','running')");
  const latest=ctx.use('pulse').sleeps().at(-1);
  if(pending===0&&latest?.state==='completed'){await ctx.use('pulse').drainDue();if(count('pulse',"SELECT count(*) AS n FROM jobs WHERE state IN ('pending','running')")===0)return;}
  const next=dbs.pulse!.prepare("SELECT min(not_before) AS at FROM jobs WHERE state='pending'").get()?.at;
  clock.advance(Math.max(30001,next===null||next===undefined?1200001:Number(next)-clock.now()+1));
 }
 throw Error('soak_queue_stalled');
}
function tables(){return Object.fromEntries(Object.entries(dbs).map(([module,db])=>[module,Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '%_fts%' AND name NOT LIKE 'sqlite_%'").all().map(row=>[String(row.name),Number(db.prepare(`SELECT count(*) AS n FROM "${String(row.name).replaceAll('"','""')}"`).get()!.n)]))]));}
function stateCounts(){return {nodes:count('memory','SELECT count(*) AS n FROM nodes'),active:count('memory',"SELECT count(*) AS n FROM nodes WHERE status='active'"),archived:count('memory',"SELECT count(*) AS n FROM nodes WHERE status='archived'"),edges:count('memory','SELECT count(*) AS n FROM edges'),dispositions:Object.fromEntries(['candidate','held','retired'].map(status=>[status,count('self',`SELECT count(*) AS n FROM dispositions WHERE status='${status}'`)])),stances:count('self','SELECT count(*) AS n FROM stances'),expectations:count('self','SELECT count(*) AS n FROM expectations WHERE outcome IS NULL AND id NOT IN (SELECT expectation_id FROM expectation_voids)'),voidExpectations:count('self','SELECT count(*) AS n FROM expectation_voids'),concerns:count('emotion',"SELECT count(*) AS n FROM concerns WHERE status IN ('open','surfaced')"),curiosities:count('pulse',"SELECT count(*) AS n FROM curiosities WHERE status IN ('open','exploring')"),logs:count('pulse','SELECT count(*) AS n FROM changesets'),sleeps:count('pulse',"SELECT count(*) AS n FROM sleeps WHERE state='completed'")};}
function archiveAudit(){
 const at=Number(dbs.pulse!.prepare("SELECT ended_at FROM sleeps WHERE state='completed' ORDER BY ended_at DESC LIMIT 1").get()?.ended_at??clock.now());
 const rows=dbs.memory!.prepare("SELECT recent_access FROM nodes WHERE status='active' AND created_at<? ORDER BY created_at,id").all(at-90*86400000);
 const cold=rows.map(row=>Math.log(0.5+(JSON.parse(String(row.recent_access)) as number[]).reduce((sum,access)=>sum+(1+Math.max(0,at-access)/86400000)**-0.4,0))<Math.log(0.6));
 return {at,archived:count('memory',"SELECT count(*) AS n FROM nodes WHERE status='archived'"),active:count('memory',"SELECT count(*) AS n FROM nodes WHERE status='active'"),activeOlderThan90Days:rows.length,coldEligibleActive:cold.filter(Boolean).length,coldInOldest128:cold.slice(0,128).filter(Boolean).length,coldOutsideOldest128:cold.slice(128).filter(Boolean).length,hotInOldest128:cold.slice(0,128).filter(value=>!value).length};
}
async function save(extra:Record<string,unknown>={}){
 const aggregate=aggregateSoak({issue:'WIVYN-189',seed,model:'loopback scripted fake model',realModelRequests:0,machine:{cpu:cpus()[0]?.model,cores:cpus().length,ram:totalmem(),release:release(),node:process.version},runnerSha256,baselineHead,scenario:{windows:6,batchesPerWindow:10,turnsPerBatch:4,days:120,plannedOwnerTurns:28800,longWindow:'F',longReplyRepeatedRecords:400,contextWindow:300000,faultPeriods:{badJson:31,length:43,httpTimeout:97},mindTimeoutMs:MIND_TIMEOUT_MS,compactionTimeoutMs:COMPACTION_TIMEOUT_MS,registeredSyntheticGitProject:true,settlement:'real core working notifications; daily full transcript status audit'},completedDays:snapshots.at(-1)?.day??0,snapshots,ownerTurns,compactions,completedProjectObservations,ranges:allRanges,operations,usage,crossWindow:{eligible:crossEligible,seen:crossSeen},emptySourcePresence:{nights:emptySourceNights,silent:emptySourceSilent},...extra});
 await writeFile(output,serializeAggregate(aggregate));
}
const started=performance.now();let failure:Record<string,unknown>|undefined;
try{
 core=await openObserved();await core.models.save(settings);await ctx.use('pulse').whenReady();await core.conversations.project({action:'add',cwd:canonicalProjectDirectory});openReaders();owner=new HeavyOwner(core,clock,[ctx.use('pulse')]);
 for(const label of labels){await owner.run([{action:'new',window:label}]);windows[label]=(await core.conversations.list({})).selectedConversationId!;}
 for(day=1;day<=120;day++){
  advanceTo(dateTarget(day-1,8));
  for(batch=0;batch<10;batch++)for(window of labels){
   await owner.run([{action:'select',window}]);
   for(turn=0;turn<4;turn++){
    await owner.run([{action:'say',text:`Day ${day} Window ${window} batch ${batch} turn ${turn}: The synthetic queue acknowledges only after the write commits. We verified a reversible recovery change. ${day%3?'Verification succeeded.':'Verification found a counterexample.'}`}]);
    clock.advance(1000);
   }
   if(day===45&&batch===1&&window==='A'){offlineUntil=clock.now()+3*3600000;operations.push({day,kind:'three-hour-disconnection'});clock.advance(30001);await owner.drain();for(let hour=0;hour<3;hour++){clock.advance(3600000);await owner.drain();}}
   clock.advance(30001);await owner.drain();lastConversationId=windows[window]!;owner.snapshots.length=0;
   for(const dim of dimensions)observeRange(`mood.${dim}`,ctx.use('emotion').moodAt(clock.now())[dim]);
  }
  if(day===20||day===65){const id=dbs.memory!.prepare("SELECT id FROM nodes WHERE kind='episode' ORDER BY created_at,id LIMIT 1").get()?.id;if(id){const result=await ctx.use('pulse').forget({nodeId:String(id)});operations.push({day,kind:'forget',count:result.nodeIds.length,counts:stateCounts(),tables:tables()});}}
  if(day===30||day===60){
   const id=lastConversationId;
   const requests=(await core.conversations.snapshot({conversationId:id})).turns;
   const target=requests.at(-1)!;const preview=await core.rewind.preview({conversationId:id,requestId:target.requestId});
   const rewound=await core.rewind.apply({operationId:randomUUID(),conversationId:id,requestId:target.requestId,previewToken:preview.previewToken,mode:'conversation_only',eraseMind:day===60});windows.F=rewound.forkedConversationId;owner=new HeavyOwner(core,clock,[ctx.use('pulse')]);for(const label of labels)await owner.run([{action:'attach',window:label,conversationId:windows[label]!}]);operations.push({day,kind:day===60?'rewind-erase':'rewind-remember',counts:stateCounts(),tables:tables()});
  }
  const turnStatuses:Record<string,number>={};for(const label of labels){const snapshot=await core.conversations.snapshot({conversationId:windows[label]!});for(const turn of snapshot.turns)turnStatuses[turn.status]=(turnStatuses[turn.status]??0)+1;}
  advanceTo(dateTarget(day,0));await drainNight();
  const baseline=dbs.emotion!.prepare('SELECT * FROM temperament WHERE id=1').get()!;for(const dim of dimensions)observeRange(`baseline.${dim}`,Number(baseline[dim]));observeRange('gain',Number(baseline.gain));
  if(!sourceDays.get(day)){emptySourceNights++;if(ctx.use('pulse').presence().text===null)emptySourceSilent++;}
  const counts=stateCounts();
  const modelUsage=usageSummary(usage.filter(row=>row.day===day));
  const currentTables=tables();
  const record:any={day,counts,archiveAudit:archiveAudit(),modelUsage,tables:currentTables,turnStatuses,ranges:structuredClone(allRanges),compactionTriggers:new Set(compactions.map(row=>row.task)).size,mood:ctx.use('emotion').moodAt(clock.now()),baseline:Object.fromEntries([...dimensions,'gain'].map(key=>[key,baseline[key]])),preTurn:{samples:timings[day]!.length,p50:percentile(timings[day]!,0.5),p95:percentile(timings[day]!,0.95)}};
  if(day%10===0){
   const sizes:Record<string,unknown>={};for(const name of Object.keys(dbs)){const main=join(root,`data/modules/${name}/${name}.sqlite`);sizes[name]=Object.fromEntries(await Promise.all(['','-wal','-shm'].map(async suffix=>[suffix||'main',await stat(main+suffix).then(s=>s.size,()=>0)])));}record.fileBytes=sizes;
   closeReaders();await core.close();const begin=performance.now();core=await openObserved();await core.conversations.list({});record.startupMs=performance.now()-begin;await ctx.use('pulse').whenReady();openReaders();
   owner=new HeavyOwner(core,clock,[ctx.use('pulse')]);for(const label of labels)await owner.run([{action:'attach',window:label,conversationId:windows[label]!}]);operations.push({day,kind:'core-restart'});
   console.log(JSON.stringify({day,elapsedMs:performance.now()-started,preTurn:record.preTurn,counts}));
  }
  snapshots.push(record);await save({elapsedMs:performance.now()-started});
 }
 const history=dbs.emotion!.prepare('SELECT at,basis FROM temperament_history ORDER BY at').all();const movement:Record<string,Record<string,number>>={};let maxDaily=0;
 for(const row of history){const date=new Date(Number(row.at)),month=`${date.getFullYear()}-${date.getMonth()+1}`,basis=JSON.parse(String(row.basis));for(const dim of dimensions){maxDaily=Math.max(maxDaily,Math.abs(basis.delta[dim]));(movement[month]??={})[dim]=((movement[month]??={})[dim]??0)+Math.abs(basis.delta[dim]);}}
 const events=Object.fromEntries(dbs.pulse!.prepare('SELECT kind,count(*) AS n FROM events GROUP BY kind').all().map(row=>[String(row.kind),Number(row.n)]));
 const gitCodes=(await readFile(gitTrace,'utf8').catch(()=>'' )).trim().split(/\s+/).filter(Boolean).map(Number);
 await save({elapsedMs:performance.now()-started,events,movement:{maxDaily,monthly:movement},projectComparison:{completedObservations:completedProjectObservations,statusCalls:gitCodes.length,statusSuccesses:gitCodes.filter(code=>code===0).length,statusFailures:gitCodes.filter(code=>code!==0).length},finished:true});
}catch(error){failure={day,batch,window,turn,fixtureRoot:root,name:error instanceof Error?error.name:'Error',reason:error instanceof Error?error.message:'unknown',jobs:dbs.pulse?.prepare("SELECT kind,state,count(*) AS n FROM jobs GROUP BY kind,state").all(),sleep:ctx?.use('pulse').sleeps().at(-1)};await save({elapsedMs:performance.now()-started,failure,finished:false});console.error(JSON.stringify({failure}));process.exitCode=1;}
finally{closeReaders();await core?.close();await server.close();if(originalPath===undefined)delete process.env.PATH;else process.env.PATH=originalPath;if(!failure)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
