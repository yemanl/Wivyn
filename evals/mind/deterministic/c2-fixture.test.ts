import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { gateway, streamed } from '../../../apps/core/src/testing/core.js';
import { fixture, type C2Meter } from '../bench/c2-common.js';

test('live-eval fixtures isolate histories and verify actual conversation model selection independently of the mind slot',async()=>{
 const luna='codex/gpt-6-luna',terra='codex/gpt-6.1-terra';
 const calls:{model:string;mind:boolean;text:string;route:string}[]=[];
 const server=await gateway((body,response)=>{
  const text=JSON.stringify(body.messages),mind=text.includes('untrustedTurns');calls.push({model:String(body.model),mind,text,route:response.req.url??''});
  const system=body.messages.filter(message=>message.role==='system').map(message=>String(message.content)).join('\n');
  const value=mind?JSON.stringify({scene:'Synthetic isolated fixture',appraisal:null,episodes:[],facts:[],stances:[],expectations:[],settled:[],ownerState:null,concerns:[],curiosities:[],used:[]}):system.includes('I reconsider episodes')?'{"reflections":[]}':system.includes('I examine candidate dispositions')?'{"verdicts":[],"dispositions":[],"autobiography":[],"relationshipEvents":[],"beliefs":[],"narrative":"","relationshipSummary":"","summaryEpisodes":[]}':system.includes('I sort unresolved concerns')?'{"concerns":[],"curiosity":null,"presence":null}':text.includes('isolated-left')?'Synthetic left response.':'Synthetic right response.';
  response.writeHead(200,{'Content-Type':'text/event-stream'});response.end(streamed(value));
 });
 const meter={foregroundPollMs:1,abortInstance(_instance:string){},check(){},settings(_instance:string,foreground=luna,mind=luna){return{providers:[{id:'fixture',name:'Synthetic evaluator fixture',api:'openai-completions' as const,baseUrl:`http://127.0.0.1:${server.port}/case/${_instance}/v1`,apiKey:['offline','placeholder'].join('-'),enabled:true,models:[luna,terra].map(id=>({id,contextWindow:300000,maxTokens:16384,reasoning:true,images:false}))}],defaultModel:{provider:'fixture',modelId:foreground},slots:{mind:{provider:'fixture',modelId:mind}},compaction:{enabled:true,thresholdPercent:85 as const}};}}as unknown as C2Meter;
 const left=await fixture(meter,'offline-left'),right=await fixture(meter,'offline-right');
 try{
  const l=(await left.core.conversations.create({conversationId:randomUUID()})).conversationId,r=(await right.core.conversations.create({conversationId:randomUUID()})).conversationId;
  assert.notEqual(left.root,right.root);
  assert.equal((await left.say(l,'Public synthetic isolated-left first observation.')).text,'Synthetic left response.');
  assert.ok(calls.every(call=>call.route.startsWith('/case/offline-left/')));
  const split=calls.length;
  assert.equal((await right.say(r,'Public synthetic isolated-right first observation.')).text,'Synthetic right response.');
  assert.ok(calls.slice(split).every(call=>!call.text.includes('isolated-left')&&call.route.startsWith('/case/offline-right/')));
  await left.register(terra,luna);
  let before=calls.length;await left.say(l,'Public synthetic isolated-left default selection alone is not a model swap.');
  assert.equal(calls.slice(before).find(call=>!call.mind)!.model,luna);
  await left.core.models.choose({conversationId:l,modelId:terra});
  before=calls.length;await left.say(l,'Public synthetic isolated-left explicitly selected the second conversation model.');
  assert.equal(calls.slice(before).find(call=>!call.mind)!.model,terra);
  assert.ok(calls.slice(before).filter(call=>call.mind).every(call=>call.model===luna));
  await left.night();assert.equal(left.ctx.use('pulse').sleeps().at(-1)!.state,'completed');
 }finally{await left.close();await right.close();await server.close();}
});
