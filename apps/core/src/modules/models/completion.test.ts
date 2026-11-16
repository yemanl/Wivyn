import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, streamed } from '../../testing/core.js';
import { CompletionHttpError } from './completion.js';

for (const api of ['openai-completions','openai-responses','anthropic-messages','google-generative-ai'] as const) {
  test(`${api} retains HTTP status for auxiliary completions without changing retry classification`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'wivyn-completion-http-'));
    let ctx!: ModuleContext, status = 400, requests = 0, concurrent = false;
    const server = await gateway((body, response) => {
      requests++;
      const code = concurrent ? JSON.stringify(body).includes('request400') ? 400 : 503 : status;
      const send = () => { response.writeHead(code, { 'Content-Type':'application/json' }); response.end(JSON.stringify({ error:{ message:'Synthetic request failure', type:'invalid_request_error' } })); };
      if (concurrent && code === 400) setTimeout(send,30); else send();
    });
    const core = await openCore(root, { env:{}, extra:[defineModule(c => ({ name:'fixture-http-status', start(){ ctx=c; } }))] });
    try {
      await core.models.save({ providers:[{ id:'fixture', name:'Synthetic HTTP fixture', enabled:true, api, baseUrl:`http://127.0.0.1:${server.port}/v1`, apiKey:'isolated-fixture-placeholder', models:[{id:'fixture', contextWindow:32768, maxTokens:4096, reasoning:false, images:false}] }], defaultModel:{provider:'fixture',modelId:'fixture'} });
      for (status of [400,413,422,500,408,429,401,403]) {
        const before = requests;
        await assert.rejects(() => ctx.use('models').complete({ system:'Return synthetic test data.', input:'Synthetic HTTP fixture.', maxTokens:100, timeoutMs:1000, signal:new AbortController().signal }), error => {
          assert.ok(error instanceof CompletionHttpError);
          assert.equal(error.status, status);
          assert.equal(error.permanent, [400,413,422].includes(status));
          return true;
        });
        assert.equal(requests, before+1);
      }
      concurrent=true;
      const errors=await Promise.all([400,503].map(async code=>{
        try { await ctx.use('models').complete({system:'Return synthetic test data.',input:`request${code}`,maxTokens:100,timeoutMs:1000,signal:new AbortController().signal}); return null; } catch(error) { return error; }
      }));
      assert.deepEqual(errors.map(error=>error instanceof CompletionHttpError?error.status:null),[400,503]);
    } finally { await core.close(); await server.close(); await rm(root,{recursive:true,force:true}); }
  });
}


test('reasoning auxiliary completions preserve the existing caller output caps on the wire', async () => {
  const root=await mkdtemp(join(tmpdir(),'wivyn-completion-output-'));
  let ctx!:ModuleContext;
  const caps:number[]=[];
  const server=await gateway((body,response)=>{
    caps.push(Number((body as any).max_completion_tokens??(body as any).max_tokens));
    response.writeHead(200,{'Content-Type':'text/event-stream'});response.end(streamed('Synthetic output.'));
  });
  const core=await openCore(root,{env:{},extra:[defineModule(c=>({name:'fixture-output-caps',start(){ctx=c;}}))]});
  try{
    await core.models.save({providers:[{id:'fixture',name:'Synthetic output fixture',enabled:true,api:'openai-completions',baseUrl:`http://127.0.0.1:${server.port}/v1`,apiKey:'isolated-fixture-placeholder',models:[{id:'codex/gpt-6-luna',contextWindow:300000,maxTokens:16384,reasoning:true,images:false}]}],defaultModel:{provider:'fixture',modelId:'codex/gpt-6-luna'}});
    for(const maxTokens of [6000,2000,4096])await ctx.use('models').complete({system:'Return synthetic data.',input:'Synthetic fixture.',maxTokens,timeoutMs:1000,signal:new AbortController().signal});
    assert.deepEqual(caps,[6000,2000,4096]);
  }finally{await core.close();await server.close();await rm(root,{recursive:true,force:true});}
});
