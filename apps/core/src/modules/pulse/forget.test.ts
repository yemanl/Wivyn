import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Conversation, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, defineModule } from '../../runtime/module.js';
import { openCore, gateway, streamed, settled } from '../../testing/core.js';
import { nodeRow } from '../../testing/memory-node.js';
import { memoryOp } from '../memory/store.js';
import type { MemoryApi } from '../memory/types.js';
import type { PulseApi } from './types.js';

const blank = { scene: 'A synthetic plan.', appraisal: null, episodes: [], facts: [], stances: [], expectations: [], settled: [], ownerState: null, concerns: [], used: [] };
test('forgetting blocks every old conversation and approximate re-extraction, edits only injected nodes and survives restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-forget-'));
  let now = 1000;
  let memory!: MemoryApi, pulse!: PulseApi, harness!: Harness, resolve!: (id: string) => Promise<Conversation>;
  const calls: string[] = [];
  let failEdit = false;
  const model = await gateway((body,response) => {
    response.writeHead(200, {'Content-Type':'text/event-stream'});
    const raw = body.messages.at(-1)?.content;
    let data: { untrustedTurns?: { requestId: string; owner: string }[] } = {};
    try { data = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw)); } catch {}
    if (data.untrustedTurns) response.end(streamed(JSON.stringify({ ...blank, facts: data.untrustedTurns.slice(0,4).map(turn => ({ op:'add',kind:'concept',title:'Orchard plan',content:'SYNTHETIC_FORGOTTEN_ORCHID',whenToRecall:'orchard',source:'told',confidence:3,evidence:[{requestId:turn.requestId,role:'owner',text:turn.owner}] })) })));
    else { calls.push(JSON.stringify(body.messages)); response.end(streamed('Understood.')); }
  });
  const extra = [defineModule(ctx => ({name:'fixture-forget',start(){
    memory=ctx.use('memory');pulse=ctx.use('pulse');harness=ctx.harness();
    const conversations=ctx.use('conversations'), original=conversations.resolve;
    conversations.resolve=async id=>{
      const native=await original(id);
      return new Proxy(native,{get(target,key){
        if(key==='submit') return (...args:Parameters<Conversation['submit']>)=>{
          if(failEdit && args[0].type==='write' && args[0].entry.kind==='wivyn.forget'){failEdit=false;throw new Error('injected_context_edit_failure');}
          return target.submit(...args);
        };
        const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
      }});
    };
    resolve=id=>conversations.resolve(id);
  }}))];
  let core = await openCore(root,{extra,now:()=>now});
  const graph = new DatabaseSync(join(root,'data/modules/memory/memory.sqlite'));
  const journal = new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
  const keyPath = join(root,'data/modules/memory/simhash.key');
  const send = async (id:string,message:string) => { const requestId=randomUUID();await core.conversations.submit({schemaVersion:1,conversationId:id,requestId,message});await settled(core,id);now+=1000;return requestId; };
  try {
    await core.models.save({providers:[{id:'fixture',name:'Fixture',baseUrl:`http://127.0.0.1:${model.port}/v1`,enabled:true,apiKey:'synthetic',models:[{id:'small',contextWindow:8192,maxTokens:1024,reasoning:false,images:false}]}],defaultModel:{provider:'fixture',modelId:'small'},compaction:{enabled:true,thresholdPercent:85}});
    const ids = [(await core.conversations.create({conversationId:randomUUID()})).conversationId,(await core.conversations.create({conversationId:randomUUID()})).conversationId];
    const originals: [string,string][] = [];
    for(const id of ids) originals.push([id,await send(id,'Please recall the orchard plan.')]);
    const node = nodeRow('forgotten',{kind:'concept',title:'Orchard plan',content:'SYNTHETIC_FORGOTTEN_ORCHID',when_to_recall:'orchard'});
    const kept = nodeRow('kept',{kind:'concept',title:'Orchard detail',content:'SYNTHETIC_KEPT_DETAIL',when_to_recall:'orchard'});
    await pulse.commit({origin:'owner',summary:'Synthetic memories',ops:[memoryOp('nodes',node),memoryOp('nodes',kept),...['forgotten','kept'].map(node_id=>memoryOp('triggers',{term:'orchard',node_id})),...originals.map(([conversation_id,request_id])=>memoryOp('evidence',{node_id:'forgotten',conversation_id,request_id,role:'owner',quote:'Please recall the orchard plan.',start:0,end:31}))]});
    for(const id of ids) await send(id,'Please recall the orchard plan.');
    assert.match(calls.at(-1)!,/SYNTHETIC_FORGOTTEN_ORCHID/);
    failEdit=true;
    await assert.rejects(pulse.forget({nodeId:'forgotten'}),/injected_context_edit_failure/);
    assert.ok(Number(journal.prepare("SELECT count(*) AS n FROM context_edits WHERE state='pending'").get()!.n)>0);
    const forgotten=journal.prepare("SELECT rejected FROM changesets ORDER BY seq DESC LIMIT 1").get()!;
    assert.deepEqual(JSON.parse(String(forgotten.rejected)),[]);
    await core.close();core=await openCore(root,{extra,now:()=>now});
    assert.equal(journal.prepare("SELECT count(*) AS n FROM context_edits WHERE state='pending'").get()!.n,0);
    assert.equal(memory.nodes(['forgotten']).length,0);
    for(const table of ['evidence','triggers','cue_embeddings']) assert.equal(graph.prepare(`SELECT count(*) AS n FROM ${table} WHERE node_id='forgotten'`).get()!.n,0);
    assert.equal(graph.prepare("SELECT count(*) AS n FROM edges WHERE src='forgotten' OR dst='forgotten'").get()!.n,0);
    const tombstones = graph.prepare('SELECT * FROM tombstones').all();
    assert.equal(tombstones.length,1);
    assert.doesNotMatch(JSON.stringify(tombstones),/SYNTHETIC_FORGOTTEN_ORCHID|Orchard plan/);
    assert.ok(memory.blocked([], 'Orchard plan SYNTHETIC_FORGOTTEN_ORCHID orchard'));
    for(const id of ids) {
      await send(id,'Continue the layout.');
      assert.doesNotMatch(calls.at(-1)!,/SYNTHETIC_FORGOTTEN_ORCHID/);
      assert.match(calls.at(-1)!,/SYNTHETIC_KEPT_DETAIL/);
      assert.match(calls.at(-1)!,/Please recall the orchard plan/);
    }
    // These old batches have not yet been introspected: replay their extraction after erecting the barrier.
    now+=30_000; await pulse.drainDue();
    assert.equal(graph.prepare("SELECT count(*) AS n FROM nodes WHERE content='SYNTHETIC_FORGOTTEN_ORCHID'").get()!.n,0);
    const rejections=journal.prepare("SELECT rejected FROM changesets WHERE origin='turn'").all();
    assert.equal(rejections.length,2);
    assert.ok(rejections.every(row=>JSON.parse(String(row.rejected)).some((r:{reason:string})=>r.reason==='forgotten_evidence')));
    const key=await readFile(keyPath);
    assert.equal((await stat(keyPath)).mode&0o777,0o600);
    await core.close();core=await openCore(root,{extra,now:()=>now});
    assert.deepEqual(await readFile(keyPath),key);
    assert.ok(memory.blocked(originals.map(([conversationId,requestId])=>({conversationId,requestId})),'a paraphrase'));
    await send(ids[0]!,'After restart.');assert.doesNotMatch(calls.at(-1)!,/SYNTHETIC_FORGOTTEN_ORCHID/);
    // The remaining node's original injection is now summarized and cannot be reached by ContextEdit.
    for(const tag of ['ONE','TWO','THREE']) await send(ids[0]!,`${tag} ${'context '.repeat(480)}`);
    const native=await resolve(ids[0]!);
    const task=await native.compact(undefined,context);
    const {outcome}=(await harness.waitForTask(task,context)).state as {outcome:{result?:{submissionId?:string}}};
    if(outcome.result?.submissionId) await (await harness.submission(outcome.result.submissionId as never,context))!.wait(context);
    await pulse.forget({nodeId:'kept'});
    assert.ok(Number(journal.prepare("SELECT count(*) AS n FROM context_edits WHERE state='unreachable'").get()!.n)>0);
    assert.ok(Number(journal.prepare("SELECT count(*) AS n FROM events WHERE kind='forget_unreachable'").get()!.n)>0);
    const turnOnly={conversationId:ids[0]!,requestId:'empty-synthetic-turn'};
    await pulse.forget({turns:[turnOnly]});
    assert.ok(memory.blocked([turnOnly],'unseen text'));
  } finally {await core.close();graph.close();journal.close();await model.close();await rm(root,{recursive:true,force:true});}
});
