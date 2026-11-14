import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gateway } from '../../../apps/core/src/testing/core.js';
import { liveMeter } from '../live/meter.js';

test('live usage distinguishes missing cache telemetry from reported zero and retains no prompt or credential', async () => {
  let requests = 0;
  const upstream = await gateway((_body, response) => {
    requests += 1;
    const usage = {
      prompt_tokens: 100,
      completion_tokens: 5,
      ...(Object.is(requests, 1) ? {} : { prompt_tokens_details: { cached_tokens: Object.is(requests, 2) ? 0 : 60 } }),
    };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [], usage }));
  });
  const meter = await liveMeter(new URL(`http://127.0.0.1:${upstream.port}/v1`), 'openai-completions');
  try {
    for (let i = 0; i < 3; i++) {
      const response = await fetch(meter.baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer synthetic-private-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'system', content: 'I review a settled batch' }, { role: 'user', content: 'PRIVATE_SYNTHETIC_PROMPT' }] }),
      });
      await response.text();
    }
    assert.deepEqual(meter.calls.map(call => call.cacheRead), [null, 0, 60]);
    assert.deepEqual(meter.calls.map(call => call.inputTokens), [100, 100, 100]);
    assert.deepEqual(meter.calls.map(call => call.kind), ['mind', 'mind', 'mind']);
    assert.doesNotMatch(JSON.stringify(meter.calls), /PRIVATE_SYNTHETIC_PROMPT|synthetic-private-key|Authorization/);
  } finally {
    await meter.close();
    await upstream.close();
  }
});

test('provider rejection is counted as one attempted request with unknown usage and numeric status',async()=>{
 const upstream=await gateway((_body,response)=>{response.writeHead(403,{'Content-Type':'application/json'});response.end(JSON.stringify({error:'Synthetic account rejection'}));});
 const meter=await liveMeter(new URL(`http://127.0.0.1:${upstream.port}/v1`),'openai-completions');
 try{
  const response=await fetch(meter.baseUrl+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{role:'user',content:'PUBLIC_SYNTHETIC_PROBE'}]})});await response.text();
  assert.equal(meter.calls.length,1);assert.equal(meter.calls[0]!.httpStatus,403);assert.equal(meter.calls[0]!.inputTokens,null);assert.equal(meter.calls[0]!.cacheRead,null);
  assert.doesNotMatch(JSON.stringify(meter.calls),/PUBLIC_SYNTHETIC_PROBE|account rejection/);
 }finally{await meter.close();await upstream.close();}
});

test('usage is available at DONE even if the upstream SSE connection stays open',async()=>{
 const upstream=await gateway((_body,response)=>{
  response.writeHead(200,{'Content-Type':'text/event-stream'});
  response.write('data: '+JSON.stringify({choices:[],usage:{prompt_tokens:123,completion_tokens:7}})+'\n\ndata: [DONE]\n\n');
 });
 const meter=await liveMeter(new URL(`http://127.0.0.1:${upstream.port}/v1`),'openai-completions');
 try{
  const response=await fetch(meter.baseUrl+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{role:'user',content:'Synthetic usage probe'}]})});
  const reader=response.body!.getReader();let text='';
  while(!text.includes('[DONE]')){const part=await reader.read();if(part.done)break;text+=new TextDecoder().decode(part.value);}
  assert.equal(meter.calls.length,1);assert.equal(meter.calls[0]!.inputTokens,123);assert.equal(meter.calls[0]!.outputTokens,7);
  await reader.cancel();
 }finally{await meter.close();await upstream.close();}
});

test('quota words in model text do not stop evaluation, while a real rejection stops further upstream requests',async()=>{
 let requests=0;
 const upstream=await gateway((_body,response)=>{
  requests++;
  response.writeHead(requests===1?200:403,{'Content-Type':'application/json'});
  response.end(JSON.stringify(requests===1?{choices:[{message:{content:'PUBLIC_QUOTA_WORDS resource_exhausted quota_exceeded'}}],usage:{prompt_tokens:10,completion_tokens:2}}:{error:{message:'Synthetic provider rejection'}}));
 });
 const meter=await liveMeter(new URL(`http://127.0.0.1:${upstream.port}/v1`),'openai-completions',{stopOnLimit:true});
 const send=()=>fetch(meter.baseUrl+'/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messages:[{role:'user',content:'PUBLIC_TEST_INPUT'}]})});
 try{
  await(await send()).text();assert.equal(meter.blocked(),null);
  await(await send()).text();assert.equal(meter.blocked(),403);
  const blocked=await send();await blocked.text();assert.equal(blocked.status,403);
  assert.equal(requests,2);assert.equal(meter.calls.length,2);assert.equal(meter.calls[1]!.inputTokens,null);
  assert.doesNotMatch(JSON.stringify(meter.calls),/PUBLIC_QUOTA_WORDS|PUBLIC_TEST_INPUT|provider rejection/);
 }finally{await meter.close();await upstream.close();}
});
