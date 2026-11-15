import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../testing/core.js';
import { defineModule,type ModuleContext } from '../../runtime/module.js';
import { memoryOp } from '../memory/store.js';
import { nodeRow } from '../../testing/memory-node.js';
import { localDay } from '../../runtime/local-day.js';
import { SLEEP_INPUT_TOKEN_LIMIT } from '../pulse/consolidation.js';
import { promptConstants } from '../pulse/prompts.js';

test('review counts evidence and verdicts in code, rebuilds next-day ground and forgets across both participants atomically',async t=>{
 const previous=process.env.TZ;process.env.TZ='Asia/Shanghai';t.after(()=>{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;});
 const root=await mkdtemp(join(tmpdir(),'wivyn-self-review-'));let now=new Date(2026,10,20,12).getTime(),ctx!:ModuleContext;
 const core=await openCore(root,{env:{},now:()=>now,extra:[defineModule(c=>({name:'fixture-review',start(){ctx=c;}}))]});
 const db=new DatabaseSync(join(root,'data/modules/self/self.sqlite'));
 try{
  const memory=ctx.use('memory'),self=ctx.use('self'),pulse=ctx.use('pulse');
  await pulse.commit({origin:'owner',summary:'Source episodes',ops:['a','b','c'].flatMap((id,i)=>[memoryOp('nodes',nodeRow(id,{created_at:now-i*86400000,salience:1})),memoryOp('evidence',{node_id:id,conversation_id:`c-${i}`,request_id:`r-${i}`,role:'owner',quote:`Quote ${i}`,start:0,end:7})])});
  const candidates=[{id:'a',statement:'A synthetic candidate',support:['a'],counter:[]}],episodes=memory.episodeBasis(['a','b','c']);
  const disposition={candidate:'a',kind:'value',statement:'A supported synthetic preference.',episodes:['a','b','c']};
  const unjudged=self.reviewPlan({dispositions:[disposition]},{now,candidates,episodes});assert.equal(unjudged.rejected[0]!.reason,'counterexample_verdict_required');
  const judged=(sources:string[],basis=episodes)=>self.reviewPlan({verdicts:[{candidate:'a',decision:'keep'}],dispositions:[{...disposition,episodes:sources}]},{now,candidates,episodes:basis});
  assert.equal((judged(['a']).ops[0]!.after as {status:string}).status,'candidate');
  assert.equal((judged(['a','b','c'],episodes.map(episode=>({...episode,rewound:true}))).ops[0]!.after as {status:string}).status,'candidate');
  assert.equal((judged(['a','b','c']).ops[0]!.after as {status:string}).status,'held');
  const calls:string[]=[];
  ctx.use('models').complete=async request=>{
   calls.push(request.system);assert.ok(Buffer.byteLength(request.system)+Buffer.byteLength(request.input)+1000<=SLEEP_INPUT_TOKEN_LIMIT);
   if(request.system===promptConstants.consolidation)return '{"reflections":[]}';
   const input=JSON.parse(request.input);assert.ok(input.candidates.every((candidate:{counterexamples:unknown})=>Array.isArray(candidate.counterexamples)));
   assert.equal(Object.hasOwn(input.state,'narrative'),false);assert.equal(Object.hasOwn(input.state.relationship,'summary'),false);
   return JSON.stringify({verdicts:[{candidate:'a',decision:'keep'}],dispositions:[disposition],autobiography:[{candidate:'a',text:'One supported autobiographical entry.',episodes:['a']}],relationshipEvents:[{candidate:'a',kind:'disclosure',text:'A supported relational event.',episodes:['a'],impact:{trust:2,ease:-1,resonance:0}}],narrative:'Synthetic learned narrative.',relationshipSummary:'Synthetic learned relationship.',summaryEpisodes:['a','b','c']});
  };
  now+=1200000;await pulse.drainDue();assert.equal(calls.length,2);
  assert.equal(db.prepare('SELECT status FROM dispositions').get()!.status,'held');assert.equal(self.ground(now).narrative,'');
  const relationship=db.prepare('SELECT * FROM relationship ORDER BY id DESC LIMIT 1').get()!;assert.equal(relationship.trust,0.02);assert.equal(relationship.ease,-0.01);assert.equal(relationship.resonance,0);
  now=localDay(now).nextStart;assert.equal(self.ground(now).narrative,'Synthetic learned narrative.');
  const forgotten=await pulse.forget({nodeId:'a'});assert.deepEqual(forgotten.rejected,[]);
  assert.equal(self.ground(now).narrative,'');assert.equal(self.ground(now).relationship,'');
  assert.equal(db.prepare('SELECT status FROM dispositions').get()!.status,'candidate');
  assert.equal(db.prepare('SELECT count(*) AS n FROM autobiography').get()!.n,0);assert.equal(db.prepare('SELECT count(*) AS n FROM relationship_events').get()!.n,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM ground_basis WHERE episode_id='a'").get()!.n,0);
  const dispositionRow=db.prepare('SELECT * FROM dispositions').get()!;assert.ok(!(JSON.parse(String(dispositionRow.support)) as string[]).includes('a'));assert.ok(!(JSON.parse(String(dispositionRow.counter)) as string[]).includes('a'));
  const journal=new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));const ops=JSON.parse(String(journal.prepare('SELECT ops FROM changesets WHERE id=?').get(forgotten.changesetId)!.ops)) as {module:string}[];assert.ok(ops.some(op=>op.module==='memory'));assert.ok(ops.some(op=>op.module==='self'));journal.close();
  const immediate=self.reviewPlan({narrative:'Cannot use normal path',relationshipSummary:'',summaryEpisodes:['b']},{now,candidates,episodes}).ops.find(op=>op.op==='narrative');
  if(immediate)assert.equal((immediate.after as {live_from:number}).live_from,localDay(now).nextStart);
 }finally{await core.close();db.close();await rm(root,{recursive:true,force:true});}
});
