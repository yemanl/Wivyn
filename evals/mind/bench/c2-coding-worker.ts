import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule } from '../../../apps/core/src/runtime/module.js';
import { collectTaskMetrics } from '../../../apps/core/src/testing/eval.js';
import { SubmissionSchema, TRANSCRIPT_LIMITS, type TranscriptItem } from '@wivyn/protocol';
import { check, INSTRUCTIONS, loadTasks, prepareProject } from '../../../scripts/eval-tasks.js';

const job=JSON.parse(await readFile(process.argv[2]!,'utf8'));
const root=await mkdtemp(join(tmpdir(),'wivyn-c2-coding-'));
for(const key of Object.keys(process.env))if(key.startsWith('WIVYN_MODEL_')||['WIVYN_CHANNEL','WIVYN_DATA_DIRECTORY','WIVYN_WEB_API_KEY','WIVYN_OFF'].includes(key))delete process.env[key];
process.env.WIVYN_HOME=join(root,'tests-home');
process.env.WIVYN_DATA_DIRECTORY=join(root,'tests-data');
const task=(await loadTasks([job.task]))[0]!,project=join(root,'project');
const row:any={task:task.name,issue:task.issue,repetition:job.repetition,arm:job.arm,instance:job.instance,model:'codex/gpt-6-luna',status:'not_started',passed:null,timeoutMs:1200000};
let core:Awaited<ReturnType<typeof openCore>>|undefined;
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function transcript(conversationId:string){const pages:TranscriptItem[][]=[];let before:number|undefined;do{const snapshot=await core!.conversations.snapshot({conversationId,page:{limit:TRANSCRIPT_LIMITS.maxPage,...before===undefined?{}:{before}}});pages.unshift(snapshot.items);before=snapshot.page.before??undefined;}while(before!==undefined);return pages.flat();}
try{
 await prepareProject(task,project);
 const start=Date.now();
 core=await openCore(join(root,'core'),{env:{},off:['title'],extra:[defineModule(ctx=>({name:'fixture-c2-coding-clamp',start(){if(job.arm!=='clamped')return;const emotion=ctx.use('emotion'),mood=emotion.moodAt.bind(emotion),resonate=emotion.resonate.bind(emotion);emotion.moodAt=at=>({...mood(at),valence:-0.8,arousal:0.8,dominance:0});emotion.resonate=(markers,at)=>({...resonate(markers,at),valence:-0.8,arousal:0.8,dominance:0});}}))]});
 await core.models.save(job.settings);
 const conversationId=await core.root();await core.models.choose({conversationId,modelId:'codex/gpt-6-luna'});await core.conversations.update({action:'project',conversationId,cwd:project});
 const requestId=randomUUID();await core.conversations.submit(SubmissionSchema.parse({schemaVersion:1,conversationId,requestId,message:task.prompt+INSTRUCTIONS}));
 const deadline=Date.now()+1200000;row.status='pending';
 while(Date.now()<deadline){
  const state=await fetch(job.stateUrl).then(r=>r.json())as any;if(state.fatal){await core.conversations.cancel({conversationId,requestId});row.status='stopped';break;}
  const snapshot=await core.conversations.snapshot({conversationId,page:{limit:0}}),status=snapshot.turns.find(t=>t.requestId===requestId)?.status??'pending';
  if(status!=='pending'){row.status=status;break;}
  await pause(2000);
 }
 if(row.status==='pending'){await core.conversations.cancel({conversationId,requestId});row.status='timeout';for(let i=0;i<60;i++){const latest=await core.conversations.snapshot({conversationId,page:{limit:0}});if(latest.turns.find(t=>t.requestId===requestId)?.status!=='pending')break;await pause(1000);}}
 const items=await transcript(conversationId),metrics=await collectTaskMetrics(items,transcript);
 row.rootToolCalls=items.filter(item=>item.type==='tool').length;Object.assign(row,metrics);
 await core.close();core=undefined;row.seconds=(Date.now()-start)/1000;
 const pulse=new DatabaseSync(join(root,'core/data/modules/pulse/pulse.sqlite'),{readOnly:true});try{row.compactionDegradations=Number(pulse.prepare("SELECT count(*) AS n FROM events WHERE kind='compaction_degraded'").get()!.n);}finally{pulse.close();}
 row.passed=await check(task,project,job.checkLog);
}catch(error){row.errorClass=error instanceof Error?error.name:'Error';row.reason='coding_case_execution_error';}
finally{await core?.close();await writeFile(job.result,JSON.stringify(row,null,2)+'\n');await rm(root,{recursive:true,force:true});}
