import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { nodeRow } from '../../../apps/core/src/testing/memory-node.js';
import { memoryOp } from '../../../apps/core/src/modules/memory/store.js';
import { estimateTokens } from '../../../apps/core/src/runtime/mind-tokens.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
const root=await mkdtemp(join(tmpdir(),'wivyn-review-night-'));
let now=new Date(2026,10,20,12).getTime(),ctx!:ModuleContext,capture=false;
const calls:{phase:string;inputTokens:number;candidates:number;existing:number;fresh:number;outputTokens:number}[]=[];
const core=await openCore(root,{env:{},now:()=>now,extra:[defineModule(c=>({name:'fixture-review-night',start(){ctx=c;}}))]});
const content=(index:number)=>String.fromCodePoint(0x4e00+index).repeat(700);
async function addEpisodes(start:number,count:number){
 await ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Synthetic bounded review sources',ops:Array.from({length:count},(_,i)=>{const n=start+i,id=`episode-${n}`;return [memoryOp('nodes',nodeRow(id,{title:`E${n}`,content:content(n),when_to_recall:`E${n}`,created_at:now,salience:1})),memoryOp('evidence',{node_id:id,conversation_id:`source-${n}`,request_id:`turn-${n}`,role:'owner',quote:content(n),start:0,end:700})];}).flat()});
}
try {
 await ctx.use('pulse').whenReady();
 ctx.use('models').complete=async request=>{
  const data=JSON.parse(request.input),phase=request.system===promptConstants.consolidation?'sleep1':request.system===promptConstants.review?'sleep2':'sleep4';
  const existing=new Set(ctx.use('self').reviewState().dispositions.map(row=>String(row.id)));
  const answer=phase==='sleep1'?{reflections:[]}:phase==='sleep2'?{verdicts:capture?data.candidates.map((c:any)=>({candidate:c.id,decision:'keep',supportingEpisodes:c.support,opposingEpisodes:[]})):[]}: {concerns:[],curiosity:null,presence:null};
  const serialized=JSON.stringify(answer);
  if(capture)calls.push({phase,inputTokens:estimateTokens(request.system+request.input),candidates:data.candidates?.length??0,existing:data.candidates?.filter((c:any)=>existing.has(c.id)).length??0,fresh:data.candidates?.filter((c:any)=>!existing.has(c.id)).length??0,outputTokens:estimateTokens(serialized)});
  return serialized;
 };
 await addEpisodes(0,20);
 const episodes=ctx.use('memory').episodeBasis(Array.from({length:20},(_,i)=>`episode-${i}`));
 for(let start=0;start<20;start+=8){
  const candidates=episodes.slice(start,start+8).map(e=>({id:e.id,statement:content(Number(e.id.split('-')[1])),support:[e.id],related:[]}));
  const planned=ctx.use('self').reviewPlan({verdicts:candidates.map(c=>({candidate:c.id,decision:'keep',supportingEpisodes:c.support,opposingEpisodes:[]})),dispositions:candidates.map(c=>({candidate:c.id,kind:'habit',statement:c.statement,episodes:c.support}))},{now,candidates,episodes});
  const committed=await ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Synthetic existing candidates',ops:planned.ops});
  if(committed.rejected.length)throw Error('review_fixture_candidate_rejected');
 }
 now+=1200000;await ctx.use('pulse').drainDue();
 now+=86400000;
 await addEpisodes(20,12);
 const concerns=Array.from({length:32},(_,i)=>ctx.use('emotion').concern({id:`concern-${i}`,status:'open',summary:content(100+i),whenToSurface:`C${i}`},now));
 const curiosities=Array.from({length:16},(_,i)=>({module:'pulse' as const,op:'curiosities',id:JSON.stringify([`question-${i}`]),before:null,after:{id:`question-${i}`,question:content(200+i),origin_conversation:null,origin_request:null,intensity:1/3,status:'open',exploration:null,created_at:now,updated_at:now}}));
 const seeded=await ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Synthetic waking sources',ops:[...concerns,...curiosities]});
 if(seeded.rejected.length)throw Error('review_fixture_source_rejected');
 capture=true;now+=1200000;await ctx.use('pulse').drainDue();
 const night=ctx.use('pulse').sleeps().at(-1);
 if(night?.state!=='completed'||calls.length!==3)throw Error('review_fixture_night_incomplete');
 await writeFile(process.argv[2]??'/tmp/wivyn-review-night.json',JSON.stringify({issue:'WIVYN-196',model:'scripted completions',realModelRequests:0,machine:{cpu:cpus()[0]?.model,release:release(),node:process.version},fixture:{existing:20,fresh:12,charactersPerStatement:700,concerns:32,curiosities:16},calls,totalInputTokens:calls.reduce((sum,row)=>sum+row.inputTokens,0)},null,2)+'\n');
} finally {await core.close();await rm(root,{recursive:true,force:true});}
