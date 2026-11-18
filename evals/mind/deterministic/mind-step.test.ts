import { mindCompletionView } from '../../../apps/core/src/modules/pulse/completion.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openC2MeterFromConfiguration,fixture } from '../bench/c2-common.js';
import { mindStepCases } from '../bench/mind-step-cases.js';
import { runStep } from '../bench/mind-step.js';
import { aggregateScores } from '../bench/mind-step-score.js';

async function setup(){
 const root=await mkdtemp(join(tmpdir(),'wivyn-step-test-'));
 const meter=await openC2MeterFromConfiguration({providers:[{id:'fixture',name:'Fixture',enabled:true,api:'openai-completions',apiKey:'synthetic',baseUrl:'http://127.0.0.1:1/v1',models:[{id:'codex/gpt-6-luna',contextWindow:300000,maxTokens:16384,reasoning:false,images:false}]}],defaultModel:{provider:'fixture',modelId:'codex/gpt-6-luna'}},root,'fake-step');
 return {root,meter,async close(){await meter.close();await rm(root,{recursive:true,force:true});}};
}

test('step scoring distinguishes correct, incorrect and missing decisions through the production handler',async()=>{
 const s=await setup(),results=[];
 try{
  for(const mode of ['correct','incorrect','missing']){
   const f=await fixture(s.meter,`score-${mode}`);
   try{
    f.ctx.use('models').complete=async request=>{
     const input=JSON.parse(request.input),requestId=input.untrustedTurns[0].requestId;
     const stances=mode==='correct'?[{requestId,op:'assert',topic:'确认任务的顺序',position:'持久写入后才确认',evidence:[{requestId,role:'wivyn',text:input.untrustedTurns[0].wivyn}]}]:mode==='incorrect'?[{requestId,op:'none'}]:[];
     return JSON.stringify({scene:'合成顺序讨论',appraisal:null,episodes:[],facts:[],stances,expectations:[],settled:[],ownerState:null,concerns:[],used:[]});
    };
    const result=await runStep(f,mindStepCases.find(c=>c.id==='stance-assert-1')!);results.push(result.fields.stance!);
    assert.equal(result.fields.stance!.correct,mode==='correct');assert.equal(result.fields.stance!.missing,mode==='missing');
    if(mode==='incorrect'){assert.equal(result.fields.stance!.fp,1);assert.equal(result.fields.stance!.fn,1);}
   }finally{await f.close();}
  }
  const aggregate=aggregateScores(results);assert.equal(aggregate.correct,1);assert.equal(aggregate.missingDecisions,1);assert.equal(aggregate.precision,0.5);assert.equal(aggregate.recall,1/3);
  assert.equal(s.meter.sum().requests,0);
 }finally{await s.close();}
});

test('review scoring evaluates episode direction and missing verdicts using actual production plans',async()=>{
 const s=await setup();
 try{
  for(const mode of ['correct','reversed','missing']){
   const f=await fixture(s.meter,`review-${mode}`),c=mindStepCases.find(c=>c.id==='review-1')!;
   try{
    f.ctx.use('models').complete=async request=>{
     const input=JSON.parse(request.input),primary=input.state.dispositions[0].id;
     const supporting=input.episodes.filter((row:any)=>c.support!.includes(row.content)).map((row:any)=>row.id),opposing=input.episodes.filter((row:any)=>c.opposition!.includes(row.content)).map((row:any)=>row.id);
     return JSON.stringify({verdicts:input.candidates.filter((row:any)=>mode!=='missing'||row.id!==primary).map((row:any)=>({candidate:row.id,decision:'keep',supportingEpisodes:row.id===primary?(mode==='reversed'?opposing:supporting):row.support,opposingEpisodes:row.id===primary?(mode==='reversed'?supporting:opposing):[]}))});
    };
    const result=await runStep(f,c);
    assert.equal(result.fields.supportingEpisodes!.correct,mode==='correct');assert.equal(result.fields.opposingEpisodes!.correct,mode==='correct');
    assert.equal(result.fields.verdictCoverage!.missing,mode==='missing');
   }finally{await f.close();}
  }
 }finally{await s.close();}
});

test('all step fixtures reach their production call and can score valid no-change replies',async()=>{
 const s=await setup();
 try{
  for(const c of mindStepCases){
   const f=await fixture(s.meter,`fixture-${c.id}`,c.now?{at:c.now}:{});let calls=0;
   try{
    f.ctx.use('models').complete=async request=>{
     calls++;const input=JSON.parse(request.input);
     if(input.untrustedTurns)return JSON.stringify({scene:'合成单步',appraisal:null,episodes:[],facts:[],stances:input.untrustedTurns.map((row:any)=>({requestId:row.requestId,op:'none'})),expectations:[],settled:input.pendingExpectations.map((row:any)=>({id:row.id,outcome:'no_evidence'})),ownerState:null,concerns:[],used:[]});
     if(input.candidates)return JSON.stringify({verdicts:input.candidates.map((row:any)=>({candidate:row.id,decision:'keep',supportingEpisodes:row.support,opposingEpisodes:[]}))});
     if(input.neighbors)return '{"reflections":[]}';
     return '{"concerns":[],"curiosity":null,"presence":null}';
    };
    const result=await runStep(f,c);assert.equal(calls,1,c.id);assert.equal(result.badJson,0,c.id);assert.ok(Object.keys(result.fields).length,c.id);
   }finally{await f.close();}
  }
 }finally{await s.close();}
});

test('a valid explicit no-change decision is scored independently of an unrelated rejected fact',async()=>{
 const s=await setup();
 try{
  for(const id of ['stance-none-1','settlement-no_evidence-1']){
   const c=mindStepCases.find(row=>row.id===id)!,f=await fixture(s.meter,`isolated-${id}`);
   try{
    f.ctx.use('models').complete=async request=>{
     const input=JSON.parse(request.input);
     return JSON.stringify({scene:'合成字段隔离',appraisal:null,episodes:[],facts:[{op:'add'}],stances:input.untrustedTurns.map((row:any)=>({requestId:row.requestId,op:'none'})),expectations:[],settled:input.pendingExpectations.map((row:any)=>({id:row.id,outcome:'no_evidence'})),ownerState:null,concerns:[],used:[]});
    };
    const result=await runStep(f,c);assert.ok(result.rejections.includes('invalid_fields'));assert.equal(result.fields[c.kind==='stance'?'stance':'settlement']!.correct,true);
   }finally{await f.close();}
  }
 }finally{await s.close();}
});

test('recorded settlement and backbone replay inputs retain every supplied field', async () => {
 const {readFile}=await import('node:fs/promises');
 const {runReplay}=await import('../bench/mind-step.js');
 const replays=JSON.parse(await readFile(new URL('../bench/mind-step-replays.json',import.meta.url),'utf8'));
 assert.equal(replays.filter((c:any)=>c.kind==='stance').length,12);
 assert.equal(replays.filter((c:any)=>c.kind==='settlement').length,10);
 const s=await setup();
 try{for(const c of replays){
  const f=await fixture(s.meter,`raw-${c.id}`,{at:Date.parse(c.input.now)});
  try{
   f.ctx.use('models').complete=async request=>{
    const view=mindCompletionView(request)!;assert.deepEqual(JSON.parse(view.input),c.input);
    const wire=JSON.parse(request.input);
    return JSON.stringify(c.kind==='stance'?{stances:wire.untrustedTurns.map((t:any)=>({requestId:t.requestId,op:'none'}))}:{settled:wire.pendingExpectations.map((x:any)=>({id:x.id,outcome:'no_evidence'}))});
   };
   const result=await runReplay(f,c);assert.equal(result.badJson,0);assert.equal(Object.values(result.fields)[0]!.correct,false);
  }finally{await f.close();}
 }}finally{await s.close();}
});
