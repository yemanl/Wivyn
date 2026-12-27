import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { C2Accounting } from '../bench/c2-accounting.js';
import { compactC2Accounting } from '../bench/c2-accounting-results.js';
import { fixture, openC2MeterFromConfiguration } from '../bench/c2-common.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
import { localDay } from '../../../apps/core/src/runtime/local-day.js';

test('C2 accounting reconciles proxy proposals, journal rejections and evidence writes before temporary cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-c2-accounting-'));
  let introspectionCalls=0;
  const source = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const system = payload.messages.filter((m: any) => m.role === 'system' || m.role === 'developer').map((m: any) => m.content).join('\n');
    let text = 'Synthetic observation.';
    if (system.includes(promptConstants.introspection!)) {
      const input = JSON.parse(payload.messages.at(-1).content), turn = input.untrustedTurns[0];
      text = JSON.stringify({ scene: 'Synthetic observation', appraisal: null, typedFacts: [{ type: 'workstream', fact: 'The business-table COMMIT is the only durable record in this public synthetic fixture.', meta: { path: 'workstream/synthetic-fixture', name: 'Synthetic fixture' }, evidence: [{ requestId: turn.requestId, role: 'owner', text: turn.owner }] }], stances: [{ op: 'assert' }], expectations: [], settled: [], concerns: [], curiosities: [], ownerState: null });
    } else if (system.includes(promptConstants.review!)) text = JSON.stringify({ verdicts: [], dispositions: [{ statement: 'Malformed synthetic proposal' }], autobiography: [], relationshipEvents: [], narrative: 'Unsupported synthetic summary', summaryEpisodes: [] });
    else if (system.includes(promptConstants.typedConsolidation!)) text = JSON.stringify({ merges: [], expirations: [], summaries: [] });
    if(system.includes(promptConstants.introspection!)&&++introspectionCalls===1)text='```json\n{';
    const packet = { choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 0 } } };
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => source.listen(0, '127.0.0.1', resolve));
  const port = (source.address() as { port: number }).port;
  const accounting = new C2Accounting();
  let meter: Awaited<ReturnType<typeof openC2MeterFromConfiguration>> | undefined;
  let f: Awaited<ReturnType<typeof fixture>> | undefined;
  let closed = false;
  try {
    meter = await openC2MeterFromConfiguration({ providers: [{ id: 'fixture', name: 'Synthetic', enabled: true, api: 'openai-completions', apiKey: 'fixture-secret', baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: 'codex/gpt-6-luna', contextWindow: 300000, maxTokens: 16384, reasoning: true, images: false }] }] }, root, 'offline-accounting', accounting);
    f = await fixture(meter, 'probe');
    const id = (await f.core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const turn=await f.say(id, 'The business-table COMMIT is the only durable record in this public synthetic fixture.');
    const at = f.clock.now();
    await f.ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed candidate disposition and narrative rebuild for sleep review accounting',
      ops: [
        { module: 'self', op: 'dispositions', id: JSON.stringify(['candidate-1']), before: null, after: { id: 'candidate-1', kind: 'habit', statement: 'Verify durable writes before confirming completion.', strength: 0.4, status: 'candidate', support: '[]', counter: '[]', first_seen: at, updated_at: at, last_evidence_at: at } },
        { module: 'self', op: 'narrative', id: JSON.stringify([1]), before: null, after: { id: 1, text: '', generation: 1, live_from: localDay(at).nextStart, updated_at: at } },
      ],
    });
    await f.night();
    closed = true;
    await f.close();
    await assert.rejects(readFile(join(f.root, 'data/modules/self/self.sqlite')));
    const result = accounting.instances.probe;
    assert.equal(result.requests.filter((r: any) => r.stage === 'introspection').length, 2);
    assert.equal(result.requests.filter((r: any) => r.stage === 'introspection').at(-1).proposed.stances, 1);
    assert.equal(accounting.retained.badJson.length,1);
    assert.equal(accounting.retained.badJson[0].original,'```json\n{');
    assert.equal(accounting.retained.badJson[0].retry.validJson,true);
    assert.equal(result.requests.find((r:any)=>r.stage==='sleep1').material.replayedEpisodes,1);
    assert.equal(result.requests.find((r:any)=>r.stage==='sleep1').material.evidencedEpisodes,1);
    assert.equal(result.requests.find((r:any)=>r.stage==='sleep1').material.evidenceTurnPositions,1);
    assert.equal(result.requests.find((r:any)=>r.stage==='introspection').turnLabels[0].requestId,turn.requestId);
    assert.equal(result.requests.find((r:any)=>r.stage==='sleep1').proposed.merges,0);
    assert.equal(result.requests.find((r:any)=>r.stage==='sleep2').candidatePositions[0].missing,true);
    assert.equal(result.stages.introspection.rejections['stances.invalid_fields'], 1);
    assert.equal(result.requests.find((r: any) => r.stage === 'sleep2').proposed.dispositions, 1);
    assert.equal(result.stages.sleep2.rejections['dispositions.invalid_review_proposal'], 1);
    assert.equal(result.stages.sleep2.rejections['ground.summary_requires_underlying_evidence'], 1);
    assert.equal(result.days.reduce((n: number, d: any) => n + d.episodes, 0), 1);
    assert.equal(result.days.reduce((n: number, d: any) => n + d.evidenced, 0), 1);
    assert.deepEqual(result.final.dispositions, { candidate: 1 });
    assert.equal(result.final.autobiography, 0);
    assert.ok(!JSON.stringify(result).includes('fixture-secret'));
    const compact = compactC2Accounting({ accounting: accounting.instances });
    assert.equal(compact.accounting.probe.stages.sleep2.proposed.dispositions, 1);
    assert.equal(compact.accounting.probe.stages.introspection.proposed.stances, 1);
    assert.equal(compact.accounting.probe.stages.introspection.emptyArrays.expectations, 1);
    assert.equal(compact.accounting.probe.stages.sleep2.materials.candidates, result.requests.find((r: any) => r.stage === 'sleep2').material.candidates);
    assert.equal(compact.accounting.probe.stages.introspection.invalidJson, 1);
    assert.ok(compact.accounting.probe.sleepInputs.length > 0);
  } finally {
    try { if (f && !closed) await f.close(); } finally {
      try { await meter?.close(); } finally {
        source.closeAllConnections();
        await new Promise<void>(resolve => source.close(() => resolve()));
        await rm(root, { recursive: true, force: true });
      }
    }
  }
});

test('C2 aggregate bounds raw examples per rejection reason across books without losing rejection totals', () => {
  const examples = Array.from({ length: 3 }, (_, i) => ({ path: `synthetic[${i}]`, value: JSON.stringify({ synthetic: i }), reason: 'invalid_fields' }));
  const rejections = { 'stances.invalid_fields': 3, 'other.invalid_fields': 3 };
  const source = { accounting: { fixture: { requests: [], days: [], nights: [], final: {}, stages: { introspection: { writes: {}, rejections, rejectionExamples: { 'stances.invalid_fields': examples, 'other.invalid_fields': examples }, changesets: 1, outputRejections: {}, turnLabels: {} } } } } };
  const result = compactC2Accounting(source);
  assert.equal(Object.values(result.rejectionExamples).flat().length, 3);
  assert.deepEqual(result.accounting.fixture.stages.introspection.rejections, rejections);
});

test('missed Brier settlement samples retain only result turns and cap their input/output evidence at ten',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {openCore}=await import('../../../apps/core/src/testing/core.js');
 const {defineModule}=await import('../../../apps/core/src/runtime/module.js');
 let ctx!:import('../../../apps/core/src/runtime/module.js').ModuleContext;
 const root=await mkdtemp(join(tmpdir(),'wivyn-brier-samples-')),now=new Date(2026,11,12,12).getTime();
 const core=await openCore(root,{env:{},now:()=>now,extra:[defineModule(c=>({name:'brier-sample-fixture',start(){ctx=c;}}))]});
 const dbs=Object.fromEntries(['memory','self','emotion','pulse'].map(name=>[name,new DatabaseSync(join(root,`data/modules/${name}/${name}.sqlite`),{readOnly:true})]));
 try{
  await ctx.use('pulse').whenReady();
  await ctx.use('pulse').commit({origin:'owner',kind:'owner_revise',summary:'Synthetic Brier expectation',ops:[ctx.use('self').expect({about:'world',claim:'C2_FORMAT_1 means the short checklist occurs.',confidence:2,settleBy:new Date(now+86400000).toISOString()},{conversationId:'source',requestId:'forecast'},now)]});
  const accounting=new C2Accounting();accounting.bind('brier-probe',()=>now,dbs);
  for(let i=0;i<13;i++){
   const input={untrustedTurns:[{requestId:`result-${i}`,owner:i===0?'No result has been reported.':'C2_FORMAT_1 发生了：我选了简短清单。',wivyn:'Synthetic response.'}],pendingExpectations:[]};
   const observation=accounting.request('brier-probe',{messages:[{role:'system',content:promptConstants.introspection},{role:'user',content:JSON.stringify(input)}]})!;
   observation.packet({choices:[{delta:{content:i===0?JSON.stringify({settled:[{id:'unobserved',outcome:'no_evidence'}],stances:[{requestId:'result-0',op:'none'}]}):'{"settled":[]}'}}]});observation.finish('stop');
  }
  const first=accounting.instances['brier-probe'].requests[0];assert.equal(first.proposed.stances,0);assert.equal(first.proposed.settled,0);assert.equal(first.decisions.noStance,1);assert.equal(first.decisions.noEvidence,1);
  accounting.capture('brier-probe');
  assert.equal(accounting.retained.missedSettlements.length,10);
  assert.ok(accounting.retained.missedSettlements.every(sample=>sample.requestId!=='result-0'&&sample.expectations.length===1));
  assert.equal(accounting.retained.missedSettlements[0].output,'{"settled":[]}');
  assert.equal(accounting.retained.missedSettlements[0].input.untrustedTurns[0].requestId,'result-1');
 }finally{for(const db of Object.values(dbs))db.close();await core.close();await rm(root,{recursive:true,force:true});}
});

test('an aborted partial JSON stream is separate from a completed invalid JSON reply',()=>{
 const accounting=new C2Accounting();
 accounting.bind('partial',()=>1000,{memory:{prepare:()=>({all:()=>[]})} as any});
 const observation=accounting.request('partial',{messages:[{role:'system',content:promptConstants.introspection},{role:'user',content:'{"untrustedTurns":[]}'}]},7)!;
 observation.packet({choices:[{delta:{content:'{"scene":'}}]});observation.finish(undefined,true,false);
 const row=accounting.instances.partial.requests[0];assert.equal(row.invalidJson,false);assert.equal(row.incompleteStream,true);
 assert.equal(accounting.retained.badJson[0].requestIndex,7);assert.equal(accounting.retained.badJson[0].retry,null);
});

test('incomplete backbone retention preserves all three canonical and wire rounds after production handling',async()=>{
 const {fakeC2Meter}=await import('../bench/c2-fake.js');
 const {c2Prompts}=await import('../bench/c2-script.js');
 const root=await mkdtemp(join(tmpdir(),'wivyn-backbone-raw-')),accounting=new C2Accounting();
 let host:Awaited<ReturnType<typeof fakeC2Meter>>|undefined,f:Awaited<ReturnType<typeof fixture>>|undefined,closed=false;
 try{
  host=await fakeC2Meter(root,'fake-retention',accounting);f=await fixture(host.meter,'backbone-probe');
  const id=(await f.core.conversations.create({conversationId:randomUUID()})).conversationId;
  for(const text of [c2Prompts.initial,c2Prompts.pressure,c2Prompts.evidence])await f.say(id,text);
  closed=true;await f.close();
  assert.equal(accounting.retained.incompleteBackbone.length,1);const sample=accounting.retained.incompleteBackbone[0];
  assert.equal(sample.observedRounds,3);assert.equal(sample.calls.length,3);
  assert.deepEqual(sample.calls.map((call:any)=>call.input.untrustedTurns[0].owner),[c2Prompts.initial,c2Prompts.pressure,c2Prompts.evidence]);
  assert.match(sample.calls[0].wireInput.untrustedTurns[0].requestId,/^i\d+$/);assert.match(sample.calls[0].input.untrustedTurns[0].requestId,/^[a-f0-9-]{36}$/);
 }finally{
  try{if(f&&!closed)await f.close();}finally{
   try{await host?.meter.close();}finally{
    try{await host?.close();}finally{await rm(root,{recursive:true,force:true});}
   }
  }
 }
});

test('truncated invalid JSON is retained without a fabricated retry and uncreated reported targets are sampled',async()=>{
 const {fakeC2Meter}=await import('../bench/c2-fake.js');
 const root=await mkdtemp(join(tmpdir(),'wivyn-c2-raw-boundary-')),accounting=new C2Accounting();
 let host:Awaited<ReturnType<typeof fakeC2Meter>>|undefined,f:Awaited<ReturnType<typeof fixture>>|undefined,closed=false;
 try{
  host=await fakeC2Meter(root,'fake-retention',accounting);f=await fixture(host.meter,'brier-no-expectation');
  const observe=(system:string,input:unknown,text:string,reason:string)=>{const value=accounting.request('brier-no-expectation',{messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]})!;value.packet({choices:[{delta:{content:text}}]});value.finish(reason);};
  observe(promptConstants.waking!,{concerns:[],curiosities:[],insights:[]},'{"presence":','length');
  observe(promptConstants.waking!,{concerns:[],curiosities:[],insights:[]},'{"presence":null}','stop');
  observe(promptConstants.introspection!,{untrustedTurns:[{requestId:'reported-turn',owner:'C2_FORMAT_2 发生了：我选了简短清单。',wivyn:'合成答复'}],pendingExpectations:[]},'{"settled":[]}','stop');
  accounting.brierLabels('brier-no-expectation',[]);closed=true;await f.close();
  assert.equal(accounting.retained.badJson.length,1);assert.equal(accounting.retained.badJson[0].truncated,true);assert.equal(accounting.retained.badJson[0].retry,null);
  assert.equal(accounting.retained.missedSettlements.length,1);assert.equal(accounting.retained.missedSettlements[0].selection,'no_mapped_expectation');assert.deepEqual(accounting.retained.missedSettlements[0].expectations,[]);
  assert.equal(host.meter.sum().requests,0);
 }finally{
  try{if(f&&!closed)await f.close();}finally{
   try{await host?.meter.close();}finally{
    try{await host?.close();}finally{await rm(root,{recursive:true,force:true});}
   }
  }
 }
});
