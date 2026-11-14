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
