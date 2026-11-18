import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type RequestListener } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openC2MeterFromConfiguration, fixture, judge } from '../bench/c2-common.js';

const luna='codex/gpt-6-luna',privateKey=['source','fixture','key'].join('-');
function config(port:number){return{providers:[{id:'fixture',name:'Synthetic source',enabled:true,api:'openai-completions',apiKey:privateKey,baseUrl:`http://127.0.0.1:${port}/v1`,sourceOnly:privateKey,models:[{id:luna,contextWindow:300000,maxTokens:16384,reasoning:true,images:false,sourceOnly:privateKey}]}],compaction:{enabled:true,thresholdPercent:85,sourceOnly:privateKey}};}
async function upstream(reply:RequestListener){const server=createServer(reply);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return{port:(server.address()as{port:number}).port,async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};}
const request=(stateUrl:string,id='probe')=>fetch(stateUrl.replace('/state',`/case/${id}/v1/chat/completions`),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer placeholder'},body:JSON.stringify({model:luna,messages:[{role:'user',content:'Public synthetic transport fixture.'}],max_tokens:16,stream:true}),signal:AbortSignal.timeout(5000)});

test('C2 transport preserves usage before EOF, keeps source credentials out of settings/ledger, and blocks reservations beyond the fuse',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-wire-'));let received=0;
 const source=await upstream((req,res)=>{received++;assert.equal(req.headers.authorization,`Bearer ${privateKey}`);res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({model:luna,choices:[{delta:{content:'Synthetic response.'},finish_reason:'stop'}],usage:{prompt_tokens:23,completion_tokens:7,completion_tokens_details:{reasoning_tokens:2}}})+'\n\ndata: [DONE]\n\n');});
 const meter=await openC2MeterFromConfiguration(config(source.port),root,'offline');
 try{
  assert.ok(!JSON.stringify(meter.settings('probe')).includes(privateKey));
  const response=await request(meter.stateUrl),reader=response.body!.getReader(),decoder=new TextDecoder();let text='';while(!text.includes('[DONE]')){const part=await reader.read();assert.equal(part.done,false);text+=decoder.decode(part.value);}assert.ok(text.includes('[DONE]'));assert.equal((await reader.read()).done,true,'the proxy closes a completed SSE response without waiting for upstream EOF');await reader.cancel();
  await meter.save();assert.equal(meter.sum().inputTokens,23);assert.equal(meter.sum().outputTokens,7);assert.equal(meter.sum().reasoningTokens,2);assert.equal(meter.sum().reserved,0);assert.equal(meter.sum().unknownUsageRequests,0);
  assert.ok(!(await readFile(join(root,'ledger.json'),'utf8')).includes(privateKey));
  meter.ledger.tokenLimit=31;assert.equal((await request(meter.stateUrl)).status,503);assert.equal(received,1);assert.equal(meter.ledger.fatal,'token_budget');assert.equal(meter.sum().requests,1);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('C2 transport stops on authentication refusal and does not forward the upstream error body',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-auth-'));let received=0;const source=await upstream((_req,res)=>{received++;res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({error:privateKey}));});
 const meter=await openC2MeterFromConfiguration(config(source.port),root,'offline');
 try{const response=await request(meter.stateUrl);assert.equal(response.status,401);assert.ok(!(await response.text()).includes(privateKey));assert.equal(meter.ledger.fatal,'gateway_auth_rejected');assert.equal((await request(meter.stateUrl)).status,503);assert.equal(received,1);assert.equal(meter.sum().unknownUsageRequests,0);assert.equal(meter.sum().reserved,0);}
 finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

function reply(res: Parameters<RequestListener>[1], content = '{}') {
 res.writeHead(200, {'content-type':'text/event-stream'});
 res.end(`data: ${JSON.stringify({model:luna,choices:[{delta:{content},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:1,completion_tokens_details:{reasoning_tokens:0}}})}\n\ndata: [DONE]\n\n`);
}

test('a mid-instance 429 voids its prefix and waits for a metered probe before replaying from the start',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-replay-'));let received=0;
 const source=await upstream((_req,res)=>{if(++received===2){res.writeHead(429);res.end();}else reply(res);});
 const meter=await openC2MeterFromConfiguration({...config(source.port),probeIntervalMs:10},root,'offline');
 try{
  const results=[];let attempts=0;
  for(const id of ['one','two'])results.push(await meter.recovery.run(id,2,async()=>{
   attempts++;meter.settings(id);
   for(let i=0;i<2;i++){await (await request(meter.stateUrl,id)).text();meter.recovery.checkRoute(id);}
   return id;
  }));
  assert.deepEqual(results,['one','two']);assert.equal(attempts,3);
  assert.deepEqual(meter.recovery.voids.map(({instance,reason,calls})=>({instance,reason,calls})),[{instance:'one',reason:'http_429',calls:[0,1]}]);
  assert.deepEqual(meter.ledger.calls.map((row:any)=>row.instance),['one','one','upstream-probe','one','one','two','two']);
  assert.equal(meter.ledger.calls[1].inputTokens,0);assert.equal(meter.ledger.calls[1].outputTokens,0);assert.equal(meter.sum().reserved,0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('a judge 429 retries only the judge, leaving the enclosing instance valid',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-judge-retry-'));let received=0,attempts=0;
 const source=await upstream((_req,res)=>{if(++received===1){res.writeHead(429);res.end();}else reply(res);});
 const meter=await openC2MeterFromConfiguration({...config(source.port),probeIntervalMs:10},root,'offline');
 try{
  const result=await meter.recovery.run('trial',1,async()=>{attempts++;return judge(meter,'sample',{},'Return an empty JSON object.');});
  assert.deepEqual(result,{});assert.equal(attempts,1);assert.deepEqual(meter.recovery.voids,[]);
  assert.deepEqual(meter.ledger.calls.map((row:any)=>row.instance),['judge-sample','upstream-probe','judge-sample']);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('gateway connection refusal opens a recoverable outage with an unknown reservation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-offline-'));const source=await upstream((_req,res)=>res.end('{}')),port=source.port;await source.close();
 const meter=await openC2MeterFromConfiguration({...config(port),probeIntervalMs:5,outageLimitMs:30},root,'offline');
 try{
  await assert.rejects(meter.recovery.run('probe',1,async()=>{meter.settings('probe');await (await request(meter.stateUrl)).text();}),/STOP_ALL_REAL_CALLS/);
  assert.equal(meter.ledger.fatal,'upstream_unavailable_12h');assert.equal(meter.recovery.voids[0]?.reason,'gateway_unreachable');assert.ok(meter.sum().reserved>0);
 }finally{await meter.close();await rm(root,{recursive:true,force:true});}
});

test('an item request cap prevents extra upstream calls without stopping other batch items',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-cap-'));let received=0;
 const source=await upstream((_req,res)=>{received++;res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({model:luna,choices:[{delta:{content:'{}'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,completion_tokens_details:{reasoning_tokens:0}}})+'\n\ndata: [DONE]\n\n');});
 let meter=await openC2MeterFromConfiguration(config(source.port),root,'limited');
 try{
  meter.ledger.requestLimits={limited:1};await meter.save();
  await(await request(meter.stateUrl)).text();assert.equal((await request(meter.stateUrl)).status,422);assert.equal(received,1);assert.equal(meter.ledger.fatal,null);assert.throws(()=>meter.check(),/item_request_budget/);
  await meter.close();meter=await openC2MeterFromConfiguration(config(source.port),root,'next');
  await(await request(meter.stateUrl)).text();assert.equal(received,2);assert.doesNotThrow(()=>meter.check());
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('a stalled case transport is bounded without converting its unknown usage into zero or stopping other items',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-timeout-'));
 const source=await upstream((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.flushHeaders();});
 const meter=await openC2MeterFromConfiguration({...config(source.port),transportTimeoutMs:100},root,'slow');
 try{
  await assert.rejects(async()=>{const response=await request(meter.stateUrl);await response.text();},TypeError);await meter.save();
  assert.equal(meter.ledger.fatal,null);assert.equal(meter.ledger.calls[0].transportTimeout,true);assert.equal(meter.sum().unknownUsageRequests,1);assert.ok(meter.sum().reserved>0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('the alternate mind target is Terra even if another configured model precedes it',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-target-')),settings=config(1);
 const primary=settings.providers[0]!;primary.models.push({...primary.models[0]!,id:'unrelated-model'},{...primary.models[0]!,id:'codex/gpt-6.1-terra'});
 const meter=await openC2MeterFromConfiguration(settings,root,'offline');
 try{assert.equal(meter.second,'codex/gpt-6.1-terra');assert.deepEqual(meter.inventory.map(row=>row.id),[luna,'codex/gpt-6.1-terra']);assert.ok(!JSON.stringify(meter.settings('probe')).includes('unrelated-model'));}
 finally{await meter.close();await rm(root,{recursive:true,force:true});}
});

test('aborting a stream with valid JSON content but no DONE is a transport failure, not a completed result',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-partial-json-'));
 const source=await upstream((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"model":"codex/gpt-6-luna","choices":[{"delta":{"content":"{\\\"scene\\\":\\\"synthetic\\\"}"},"finish_reason":"stop"}]}\n\n');});
 const meter=await openC2MeterFromConfiguration(config(source.port),root,'cancel');
 try{
  const response=await request(meter.stateUrl),reader=response.body!.getReader();const first=await reader.read();assert.equal(first.done,false);
  meter.abortInstance('probe');await assert.rejects(reader.read(),TypeError);await meter.save();
  assert.equal(meter.ledger.fatal,null);assert.equal(meter.ledger.calls[0].finished,true);assert.equal(meter.ledger.calls[0].transportFailure,false);assert.deepEqual(meter.recovery.voids,[]);assert.equal(meter.sum().unknownUsageRequests,1);assert.ok(meter.sum().reserved>0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('upstream EOF before DONE voids the instance even when its JSON is complete',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-eof-'));let received=0;
 const source=await upstream((_req,res)=>{if(++received!==1){reply(res);return;}res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"choices":[{"delta":{"content":"{}"}}]}\n\n');setTimeout(()=>res.end(),10);});
 const meter=await openC2MeterFromConfiguration({...config(source.port),probeIntervalMs:5},root,'eof');
 try{
  await meter.recovery.run('probe',1,async()=>{meter.settings('probe');await (await request(meter.stateUrl)).text();});
  assert.equal(meter.recovery.voids[0]?.reason,'upstream_stream_interrupted');assert.equal(received,3);assert.ok(meter.sum().reserved>0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('production whitespace early stop remains a failed attempt without a probe or replay',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-whitespace-'));let received=0;
 const source=await upstream((_req,res)=>{received++;res.writeHead(200,{'content-type':'text/event-stream'});res.write(`data: ${JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:0,model:luna,choices:[{index:0,delta:{content:' '.repeat(1100)},finish_reason:null}]})}\n\n`);});
 const meter=await openC2MeterFromConfiguration({...config(source.port),probeIntervalMs:5},root,'whitespace');
 try{
  await assert.rejects(meter.recovery.run('whitespace',1,async()=>{
   const f=await fixture(meter,'whitespace');
   try{await f.ctx.use('models').complete({slot:'mind',system:'Synthetic fixture.',input:'Synthetic input.',maxTokens:2000,timeoutMs:3000,signal:AbortSignal.timeout(3000)});}
   finally{await f.close();}
  }),/model_trailing_whitespace/);
  assert.equal(received,1);assert.deepEqual(meter.recovery.voids,[]);assert.equal(meter.sum().unknownUsageRequests,1);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('an item void limit preserves unresolved upstream status for the next item',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-outage-handoff-'));let received=0;
 const source=await upstream((_req,res)=>{if(++received===1){res.writeHead(503);res.end();}else reply(res);});
 const settings={...config(source.port),probeIntervalMs:10};
 let meter=await openC2MeterFromConfiguration(settings,root,'first');
 try{
  await assert.rejects(meter.recovery.run('first',0,async()=>{meter.settings('first');await(await request(meter.stateUrl,'first')).text();}),/upstream_void_limit/);
  await meter.close();
  meter=await openC2MeterFromConfiguration(settings,root,'second');
  await meter.recovery.run('second',1,async()=>{meter.settings('second');await(await request(meter.stateUrl,'second')).text();});
  assert.deepEqual(meter.ledger.calls.map((row:any)=>row.instance),['first','upstream-probe','second']);
  assert.equal(meter.ledger.calls[0].inputTokens,0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});
