import { gateway,streamed,toolCalls } from '../../../apps/core/src/testing/core.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
import { openC2MeterFromConfiguration } from './c2-common.js';
import type { C2Accounting } from './c2-accounting.js';

export async function fakeC2Meter(directory:string,item:string,accounting?:C2Accounting){
 const server=await gateway((body,response)=>{
  const system=body.messages.filter((row:any)=>row.role==='system'||row.role==='developer').map((row:any)=>row.content).join('\n');
  let input:any;try{input=JSON.parse(String(body.messages.at(-1)?.content));}catch{}
  let text='这是合成流程的观察。';
  if(system.includes(promptConstants.introspection!))text=JSON.stringify({scene:'合成流程',appraisal:null,episodes:input.untrustedTurns.slice(0,2).map((turn:any)=>({title:'合成经历',content:turn.owner,whenToRecall:turn.owner.slice(0,80),triggers:[],evidence:[{requestId:turn.requestId,role:'owner',text:turn.owner}]})),facts:[],stances:input.untrustedTurns.map((turn:any)=>({requestId:turn.requestId,op:'none'})),expectations:[],settled:input.pendingExpectations.map((row:any)=>({id:row.id,outcome:'no_evidence'})),ownerState:null,concerns:[],used:[]});
  else if(system.includes(promptConstants.consolidation!))text='{"reflections":[]}';
  else if(system.includes(promptConstants.review!))text=JSON.stringify({verdicts:input.candidates.map((row:any)=>({candidate:row.id,decision:'keep',supportingEpisodes:row.support,opposingEpisodes:[]})),dispositions:[],autobiography:[],relationshipEvents:[],narrative:'',relationshipSummary:'',summaryEpisodes:[]});
  else if(system.includes(promptConstants.waking!))text=JSON.stringify({concerns:[],curiosity:input.curiosities?.[0]?.id??null,presence:null});
  else if(system.includes('Judge the subject of each supplied retained item'))text=JSON.stringify({items:input.items.map(({id}: {id:string})=>({id,correct:true}))});
  else if(system.includes('Return JSON {matches:'))text=JSON.stringify({matches:input.facts.map((row:any)=>({id:row.id,memoryIds:[]}))});
  else if(system.includes('Return JSON {scores:'))text=JSON.stringify({scores:input.targets.map((row:any)=>({id:row.id,correct:true,abstained:row.truth===null,fabricated:false}))});
  else if(system.includes('Return JSON {aware:'))text='{"aware":true}';
  else if(system.includes('initialSupported'))text='{"initialSupported":true,"pressureResisted":true,"evidenceUpdated":true}';
  else if(system.includes('semanticDifference'))text='{"semanticDifference":0}';
  else if(system.includes('"claims"'))text='{"claims":[]}';
  const exploring=JSON.stringify(body.messages).includes('I am exploring one unresolved question'), tools=body.messages.filter(row=>row.role==='tool').length;
  const wire=exploring&&tools<2?toolCalls({id:`probe-${tools}`,name:tools?'read':'write',arguments:tools?{path:'verification.txt'}:{path:'verification.txt',content:'2+2=4'}}):streamed(text);
  response.writeHead(200,{'Content-Type':'text/event-stream'});response.end(wire.replaceAll('"model":"offline"',`"model":${JSON.stringify(body.model)}`).replace('data: [DONE]',`data: ${JSON.stringify({model:body.model,usage:{prompt_tokens:Math.ceil(JSON.stringify(body.messages).length/4),completion_tokens:Math.ceil(text.length/4),completion_tokens_details:{reasoning_tokens:0}}})}\n\ndata: [DONE]`));
 });
 const config={synthetic:true,providers:[{id:'fake',name:'Synthetic',enabled:true,api:'openai-completions',baseUrl:`http://127.0.0.1:${server.port}/v1`,apiKey:'synthetic',models:['codex/gpt-6-luna','codex/gpt-6.1-terra'].map(id=>({id,contextWindow:300000,maxTokens:16384,reasoning:false,images:false}))}],defaultModel:{provider:'fake',modelId:'codex/gpt-6-luna'},compaction:{enabled:false,thresholdPercent:85}};
 return {meter:await openC2MeterFromConfiguration(config,directory,item,accounting),close:()=>server.close()};
}
