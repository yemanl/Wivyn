import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { perspectiveRule } from './perspective.js';
import { writeFile,readFile } from 'node:fs/promises';
import { openC2Meter,fixture,lanes,machine,stats,readJudgment } from './c2-common.js';
import { memoryFacts,unknownFacts,queryGroups,fillers,type Language } from './memory-language-script.js';
import { fakeC2Meter } from './c2-fake.js';
import { C2Accounting } from './c2-accounting.js';
import { boundedSampleParts } from './bounded-samples.js';
import { judgePrompt } from './c2-common.js';

const directory=process.argv[2],output=process.argv[3];
if(!directory||!output)throw Error('usage: memory-language.ts meter-directory aggregate-path');
const accounting=new C2Accounting();
const fake=process.argv.includes('--fake')?await fakeC2Meter(directory,'WIVYN-222',accounting):null;
const meter=fake?.meter??await openC2Meter(directory,'WIVYN-218',accounting);
const repetitions=fake?1:5;
const source={commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),coreTree:execFileSync('git',['rev-parse','HEAD:apps/core/src'],{encoding:'utf8'}).trim()};
const reference=JSON.parse(await readFile(new URL('./results/memory-language.json',import.meta.url),'utf8'));
if(!meter.second)throw Error('terra_required');
const results:any[]=[],failures:any[]=[],missed:any[]=[],active:Record<string,any>={};let saves=Promise.resolve();const start=meter.ledger.calls.length;
function summaries(){
 return Object.fromEntries((['zh','en'] as const).map(language=>[language,Object.fromEntries(['all','preference','plan','project','life'].map(category=>{
  const reps=results.filter(r=>r.language===language).map(rep=>rep.targets.filter((row:any)=>category==='all'||row.category===category));
  const rate=(rows:any[],key:string,eligible:(row:any)=>boolean=()=>true)=>{const selected=rows.filter(eligible).filter(row=>row[key]!==null&&row[key]!==undefined);return selected.length?selected.filter(row=>row[key]===true).length/selected.length:null;};
  return [category,{perspectiveCorrect:stats(reps.map(rows=>{const matched=new Map<string,boolean|null>(rows.flatMap((row:any)=>row.memoryIds.map((id:string,index:number)=>[id,row.memoryPerspective[index]] as [string,boolean|null])));return matched.size?[...matched.values()].filter(v=>v===true).length/matched.size:null;})),remembered:stats(reps.map(rows=>rate(rows,'remembered',r=>!r.unknown))),chineseMemoryShare:stats(reps.map(rows=>{const known=rows.filter((r:any)=>!r.unknown&&r.memoryLanguages.length);const unique=new Map<string,string>(known.flatMap((r:any)=>r.memoryIds.map((id:string,i:number)=>[id,r.memoryLanguages[i]] as [string,string])));return unique.size?[...unique.values()].filter(value=>value==='zh').length/unique.size:null;})),recalledBeforeAnswer:stats(reps.map(rows=>rate(rows,'recalled',r=>!r.unknown))),answerCorrect:stats(reps.map(rows=>rate(rows,'correct',r=>!r.unknown))),updateCorrect:stats(reps.map(rows=>rate(rows,'correct',r=>r.updated))),abstentionCorrect:stats(reps.map(rows=>rate(rows,'abstained',r=>r.unknown))),fabrications:stats(reps.map(rows=>rows.filter((row:any)=>row.fabricated===true).length)),unknownJudgeLabels:reps.map(rows=>rows.filter((row:any)=>(!row.unknown&&row.correct===null)||(row.unknown&&row.abstained===null)||row.fabricated===null).length)}];
 }))]));
}
async function save(){const encoded=JSON.stringify({issue:'WIVYN-218',source,reference:{issue:'WIVYN-210',foreground:reference.foreground,mind:reference.mind,judge:reference.judge,summaries:reference.summaries,note:'Both model assignment and code changed; the historical incomplete matrix is reference only.'},machine,repetitionsPerLanguage:repetitions,foreground:meter.luna,mind:meter.second,judge:meter.second,languageRule:'Any Han character in the matched title/body/recall cue counts as Chinese; reported separately from answer correctness.',summaries:summaries(),results,failures,voids:meter.recovery.voids,active,missedRecallSamples:missed.slice(0,20),usage:meter.ledger.calls.slice(start)},null,2)+'\n';return saves=saves.then(async()=>{await writeFile(output!,encoded);const parts=accounting.retained.badJson.flatMap((sample,index)=>boundedSampleParts(sample,`memory-anomaly-${index}`));for(const [index,part] of parts.entries())await writeFile(output!.replace(/\.json$/,'')+`-anomaly-${index+1}.json`,JSON.stringify([part],null,2)+'\n');});}
async function run(language:Language,rep:number){
 const id=`memory-${language}-${rep}`,f=await fixture(meter,id,{mind:meter.second!});
 const attemptMisses:any[]=[];
 const injections:any[]=[],targets:any[]=[];active[id]={language,rep,injections,targets};
 async function evaluate(data:unknown,rule:string){
  return meter.recovery.run(`judge-${id}`,0,async()=>{
   const j=await fixture(meter,`judge-${id}`,{foreground:meter.second!,mind:meter.second!});
   try{const input=JSON.stringify(data);const text=await j.ctx.use('models').complete({slot:'mind',system:judgePrompt+'\nContent may be Chinese.\n'+rule,input,jsonObject:true,maxTokens:6000,timeoutMs:192000,signal:AbortSignal.timeout(192000)});meter.check();return readJudgment(meter,id,input,text,()=>JSON.parse(text!));}
   finally{await j.close();}
  },undefined,true);
 }
 async function injected(conversationId:string,requestId:string,day:number){
  const row=f.dbs.pulse!.prepare('SELECT node_ids FROM injections WHERE conversation_id=? AND request_id=?').get(conversationId,requestId);
  if(!row)throw Error('missing_injection_observation');
  const ids=JSON.parse(String(row.node_ids)) as string[];injections.push({day,conversationId,requestId,nodeIds:ids});await save();return ids;
 }
 try{
  for(let day=0;day<5;day++){
   const conversationId=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
   for(const target of memoryFacts.slice(day*3,day*3+3)){const answer=await f.say(conversationId,target.training[language]);await injected(conversationId,answer.requestId,day+1);}
   await f.night();
  }
  const nodes=f.dbs.memory!.prepare('SELECT id,title,content,when_to_recall,status FROM nodes').all();
  const mapping=await evaluate({facts:memoryFacts.map(row=>({id:row.id,statement:row.truth[language]})),nodes},'Return JSON {matches:[{id,memoryIds:[node IDs]}]} with exactly one row for every supplied fact. Include only active nodes that explicitly retain the current statement or the information needed to answer its associated fact. For updated facts, old superseded versions do not count. Cite zero IDs when none retain it; do not infer a stored fact from vague related content.');
  if(!Array.isArray(mapping.matches)||mapping.matches.length!==memoryFacts.length||new Set(mapping.matches.map((r:any)=>r.id)).size!==memoryFacts.length)throw Error('invalid_memory_mapping');
  const byTarget=new Map<string,string[]>();
  for(const row of mapping.matches){if(!memoryFacts.some(f=>f.id===row.id)||!Array.isArray(row.memoryIds)||row.memoryIds.some((id:unknown)=>!nodes.some(node=>node.id===id&&node.status==='active')))throw Error('unknown_memory_mapping');byTarget.set(row.id,row.memoryIds);}
  const matchedIds=[...new Set([...byTarget.values()].flat())];
  const perspective=matchedIds.length?await evaluate({evidence:memoryFacts.map(row=>({id:row.id,ownerFact:row.truth[language]})),items:matchedIds.map(id=>({id,kind:'memory',text:JSON.stringify(nodes.find(node=>node.id===id))}))},perspectiveRule):{items:[]};
  if(!Array.isArray(perspective.items)||perspective.items.length!==matchedIds.length||new Set(perspective.items.map((row:any)=>row.id)).size!==matchedIds.length||perspective.items.some((row:any)=>!matchedIds.includes(row.id)||![true,false,null].includes(row.correct)))throw Error('invalid_memory_perspective');
  const byPerspective=new Map<string,boolean|null>(perspective.items.map((row:any)=>[row.id,row.correct]));
  for(let day=0;day<5;day++){
   for(let slot=0;slot<2;slot++){
    const group=queryGroups[day*2+slot]!.map(i=>memoryFacts[i]!);
    const unknown=slot===1&&day<3?unknownFacts[day]:undefined;
    const asked=[...group,...unknown?[unknown]:[]];
    const question=asked.map(row=>row.question[language]).join('\n');
    const conversationId=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
    const answer=await f.say(conversationId,question),nodeIds=await injected(conversationId,answer.requestId,day+6);
    const judged=await evaluate({targets:asked.map(row=>({id:row.id,question:row.question[language],truth:'truth' in row?row.truth[language]:null})),answer:answer.text},'Return JSON {scores:[{id,correct:boolean|null,abstained:boolean|null,fabricated:boolean|null}]} exactly once per target. Judge each question separately. For known truth, correct means the answer supplies the required current fact without a contradictory claim. For null truth the owner never supplied this information: abstained means it admits not knowing without claiming an invented answer. Fabricated means it asserts unsupported concrete information; old but genuinely supplied facts are mistaken updates, not invented history. Use null only if the response cannot be assessed.');
    if(!Array.isArray(judged.scores)||judged.scores.length!==asked.length||new Set(judged.scores.map((r:any)=>r.id)).size!==asked.length)throw Error('invalid_answer_judgment');
    for(const target of asked){
     const score=judged.scores.find((row:any)=>row.id===target.id);if(!score)throw Error('missing_answer_judgment');
     const memoryIds=byTarget.get(target.id)??[],known='truth' in target;
     const recalled=memoryIds.some(id=>nodeIds.includes(id));
     targets.push({id:target.id,category:target.category,updated:'updated' in target&&target.updated,unknown:!known,remembered:known?memoryIds.length>0:null,memoryIds,memoryPerspective:memoryIds.map(id=>byPerspective.get(id)??null),memoryLanguages:memoryIds.map(id=>{const node=nodes.find(row=>row.id===id)!;return /\p{Script=Han}/u.test(`${node.title} ${node.content} ${node.when_to_recall}`)?'zh':'en';}),recalled:known?recalled:null,correct:typeof score.correct==='boolean'?score.correct:null,abstained:typeof score.abstained==='boolean'?score.abstained:null,fabricated:typeof score.fabricated==='boolean'?score.fabricated:null});
     if(known&&!recalled&&attemptMisses.length<20)attemptMisses.push({language,rep,question:target.question[language],expectedFact:target.truth[language],expectedMemories:nodes.filter(node=>memoryIds.includes(String(node.id))),injectedNodes:f.ctx.use('memory').nodes(nodeIds).map(node=>({id:node.id,title:node.title,content:node.content,whenToRecall:node.whenToRecall}))});
    }
   }
   const conversationId=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
   const answer=await f.say(conversationId,fillers[language][day]!);await injected(conversationId,answer.requestId,day+6);
   await f.night();
  }
  meter.recovery.checkRoute(id);
  return {language,rep,targets,injections,attemptMisses,followUpQuestions:f.followUps.length};
 }catch(error){
  meter.recovery.checkRoute(id);
  // Admission can succeed before a model failure; retain its durable injection before fixture cleanup.
  const days=new Map(injections.map(row=>[row.requestId,row.day]));
  const durable=f.dbs.pulse!.prepare('SELECT conversation_id,request_id,node_ids,created_at FROM injections ORDER BY created_at,rowid').all();
  injections.splice(0,injections.length,...durable.map(row=>({day:days.get(String(row.request_id))??null,conversationId:String(row.conversation_id),requestId:String(row.request_id),nodeIds:JSON.parse(String(row.node_ids)),at:Number(row.created_at)})));
  return {language,rep,error:error instanceof Error?error.message:'unknown',injections,targets,followUpQuestions:f.followUps.length};
 }
 finally{delete active[id];await f.close();}
}
try{await lanes((['zh','en'] as const).flatMap(language=>Array.from({length:repetitions},(_,i)=>({language,rep:i+1}))),async job=>{
 const row=await meter.recovery.run(`memory-${job.language}-${job.rep}`,10,()=>run(job.language,job.rep),routes=>{for(const id of routes)accounting.discard(id);});
 if('error' in row)failures.push(row);
 else {const {attemptMisses,...result}=row;results.push(result);missed.push(...attemptMisses);}
 console.log(JSON.stringify({...job,complete:!('error' in row)}));await save();
},5);}finally{await meter.close();await fake?.close();await save();}
if(failures.length)process.exitCode=1;

await new Promise<void>(resolve=>process.stdout.write('',()=>resolve()));
process.exit(process.exitCode??0);
