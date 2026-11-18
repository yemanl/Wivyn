import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer, type RequestListener } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openC2MeterFromConfiguration } from '../bench/c2-common.js';

const luna='codex/gpt-6-luna',privateKey=['source','fixture','key'].join('-');
function config(port:number){return{providers:[{id:'fixture',name:'Synthetic source',enabled:true,api:'openai-completions',apiKey:privateKey,baseUrl:`http://127.0.0.1:${port}/v1`,sourceOnly:privateKey,models:[{id:luna,contextWindow:300000,maxTokens:16384,reasoning:true,images:false,sourceOnly:privateKey}]}],compaction:{enabled:true,thresholdPercent:85,sourceOnly:privateKey}};}
async function upstream(reply:RequestListener){const server=createServer(reply);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return{port:(server.address()as{port:number}).port,async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};}
const request=(stateUrl:string)=>fetch(stateUrl.replace('/state','/case/probe/v1/chat/completions'),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer placeholder'},body:JSON.stringify({model:luna,messages:[{role:'user',content:'Public synthetic transport fixture.'}],max_tokens:16,stream:true}),signal:AbortSignal.timeout(5000)});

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
 try{const response=await request(meter.stateUrl);assert.equal(response.status,401);assert.ok(!(await response.text()).includes(privateKey));assert.equal(meter.ledger.fatal,'gateway_auth_rejected');assert.equal((await request(meter.stateUrl)).status,503);assert.equal(received,1);assert.equal(meter.sum().unknownUsageRequests,1);assert.ok(meter.sum().reserved>0);}
 finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('C2 transport stops after ten continuous minutes of rate limiting',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-rate-'));const source=await upstream((_req,res)=>{res.writeHead(429,{'content-type':'application/json'});res.end('{}');});const meter=await openC2MeterFromConfiguration(config(source.port),root,'offline');
 try{assert.equal((await request(meter.stateUrl)).status,429);assert.equal(meter.ledger.fatal,null);meter.ledger.rateLimitedSince=Date.now()-600001;const end=Date.now()+2500;while(!meter.ledger.fatal&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(meter.ledger.fatal,'continuous_rate_limit');}
 finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('C2 transport stops on an unreachable gateway and retains unknown-usage reservation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-offline-'));const source=await upstream((_req,res)=>res.end('{}')),port=source.port;await source.close();const meter=await openC2MeterFromConfiguration(config(port),root,'offline');
 try{assert.equal((await request(meter.stateUrl)).status,502);assert.equal(meter.ledger.fatal,'gateway_transport_failed');assert.equal(meter.sum().unknownUsageRequests,1);assert.ok(meter.sum().reserved>0);assert.equal(meter.sum().inputTokens,0);assert.equal(meter.sum().outputTokens,0);}
 finally{await meter.close();await rm(root,{recursive:true,force:true});}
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
  assert.equal(meter.ledger.fatal,null);assert.equal(meter.ledger.calls[0].finished,true);assert.equal(meter.ledger.calls[0].transportFailure,true);assert.equal(meter.sum().unknownUsageRequests,1);assert.ok(meter.sum().reserved>0);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});

test('per-model rate-limit tracking resets across closed processes and is not cleared by another healthy model',async()=>{
 const root=await mkdtemp(join(tmpdir(),'c2-per-model-rate-'));let terraHealthy=false;
 const source=await upstream(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());
  if(body.model==='codex/gpt-6.1-terra'&&!terraHealthy){res.writeHead(429,{'content-type':'application/json'});res.end('{}');return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: '+JSON.stringify({model:body.model,choices:[{delta:{content:'{}'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,completion_tokens_details:{reasoning_tokens:0}}})+'\n\ndata: [DONE]\n\n');
 });
 const settings=config(source.port);settings.providers[0]!.models.push({...settings.providers[0]!.models[0]!,id:'codex/gpt-6.1-terra'});
 const postModel=(stateUrl:string,model:string)=>fetch(stateUrl.replace('/state','/case/probe/v1/chat/completions'),{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer placeholder'},body:JSON.stringify({model,messages:[{role:'user',content:'Public synthetic transport fixture.'}],max_tokens:16,stream:true}),signal:AbortSignal.timeout(5000)});
 let meter=await openC2MeterFromConfiguration(settings,root,'first');
 try{
  assert.equal((await postModel(meter.stateUrl,'codex/gpt-6.1-terra')).status,429);
  const first=meter.ledger.rateLimitedSince;assert.equal(typeof first,'number');
  await(await postModel(meter.stateUrl,luna)).text();
  assert.equal(meter.ledger.rateLimitedSince,first,'a healthy foreground model must not erase an active mind-model rate limit');
  meter.ledger.rateLimitedSince=Date.now()-700000;await meter.close();
  meter=await openC2MeterFromConfiguration(settings,root,'second');
  assert.equal(meter.ledger.rateLimitedSince,null,'idle offline time between closed CLI runs must not count as continuous rate limiting');
  assert.equal((await postModel(meter.stateUrl,'codex/gpt-6.1-terra')).status,429);assert.equal(typeof meter.ledger.rateLimitedSince,'number');
  terraHealthy=true;await(await postModel(meter.stateUrl,'codex/gpt-6.1-terra')).text();await meter.save();
  assert.equal(meter.ledger.rateLimitedSince,null);
 }finally{await meter.close();await source.close();await rm(root,{recursive:true,force:true});}
});
