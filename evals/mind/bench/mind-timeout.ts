import { readFile, mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { homedir, tmpdir, cpus, release } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule, BACKGROUND_CONTEXT, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import type { CompletionRequest } from '../../../apps/core/src/modules/models/index.js';
import { CompletionLengthError } from '../../../apps/core/src/modules/models/completion.js';
import { mindCompaction, cleanTranscript } from '../../../apps/core/src/modules/pulse/compaction.js';
import { personaHits } from '../../../apps/core/src/testing/persona.js';
import { forwardMeteredCompletion } from './luna-stream.js';

const output=process.argv[2]??'/tmp/wivyn-mind-timeout.json';
const configPath=join(homedir(),'.wivyn-nightly/config.json');
const before=await stat(configPath),config=JSON.parse(await readFile(configPath,'utf8'));
const provider=config.providers.find((p:any)=>p.enabled&&p.models.some((m:any)=>m.id==='codex/gpt-6-luna'));
const model=provider?.models.find((m:any)=>m.id==='codex/gpt-6-luna');
if(!model||provider.api!=='openai-completions'||!provider.apiKey)throw Error('nightly_luna_unavailable');
const endpoint=new URL(provider.baseUrl);
if(endpoint.hostname!=='127.0.0.1'||endpoint.port!=='3425')throw Error('unexpected_gateway');
const ref={provider:provider.id,modelId:model.id};
const prompts={system:'Generate public synthetic diagnostic records. Return plain text only.',longOutput:'Write 80 numbered records. Each record must contain 60 English words describing a different fictional durable-queue recovery check: setup, interrupted write, observation and next action. Include concrete fictional identifiers. Write every record in full; do not shorten the list or replace records with a summary. No introduction or conclusion. This is synthetic throughput measurement.'};
const hits=personaHits(prompts);if(hits.length)throw Error('persona_check_failed');
const runnerSha256=createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex');
const tokenLimit=5000000,ceilingMs=600000;
const estimates={longOutput:{requests:3,tokens:40000},compaction:{requests:9,tokens:1000000}};
const requests:any[]=[],samples:any[]=[];
let fatal:string|null=null,kind='',sample=0,wire:any={},unknownReserved=0,rateLimitedSince:number|null=null;
const totals=()=>({requests:requests.length,inputTokens:requests.reduce((s,r)=>s+(r.inputTokens??0),0),outputTokens:requests.reduce((s,r)=>s+(r.outputTokens??0),0),reasoningTokens:requests.some(r=>r.reasoningTokens==null)?null:requests.reduce((s,r)=>s+r.reasoningTokens,0),knownReasoningTokens:requests.reduce((s,r)=>s+(r.reasoningTokens??0),0),unknownUsageRequests:requests.filter(r=>r.inputTokens==null||r.outputTokens==null).length,unknownReserved});
async function save(){await writeFile(output,JSON.stringify({issue:'WIVYN-198',baselineHead:'f06c9c9',runnerSha256,model:{id:model.id,api:provider.api,configuredContextWindow:model.contextWindow,evaluationContextWindow:300000,maxTokens:model.maxTokens,reasoning:model.reasoning},machine:{cpu:cpus()[0]?.model,cores:cpus().length,release:release(),node:process.version},tokenLimit,ceilingMs,estimates,personaHits:hits,requests,samples,totals:totals(),fatal},null,2)+'\n');}
const server=createServer(async(req,res)=>{
  const observed=wire,controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  try{
    if(fatal){res.writeHead(503);res.end('{}');return;}
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);const body=Buffer.concat(chunks);
    if(JSON.parse(body.toString()).model!==model.id)throw Error('unexpected_requested_model');
    const headers=new Headers();for(const [key,value]of Object.entries(req.headers))if(typeof value==='string'&&!['host','connection','content-length','accept-encoding'].includes(key))headers.set(key,value);
    headers.set('authorization',`Bearer ${provider.apiKey}`);observed.startedAt=performance.now();
    const upstream=await fetch(new URL(req.url!,endpoint.origin),{method:'POST',headers,body,redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(ceilingMs)])});
    observed.httpStatus=upstream.status;if([401,403].includes(upstream.status))fatal='gateway_auth_rejected';
    res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'text/event-stream'});
    await forwardMeteredCompletion(upstream.body,chunk=>{if(!res.destroyed)res.write(chunk);},observed);res.end();
  }catch{
    if(!observed.streamDone)observed.transportFailure=true;
    if(!controller.signal.aborted)fatal??='gateway_transport_failed';
    if(!res.headersSent)res.writeHead(502);res.end('{}');
  }
});
await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=(server.address()as{port:number}).port;
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'wivyn-timeout-calibration-'));let ctx!:ModuleContext;
  const core=await openCore(root,{env:{},now:()=>new Date(2026,10,20,12).getTime(),off:['title'],extra:[defineModule(c=>({name:'fixture-calibration',start(){ctx=c;}}))]});
  const db=new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
  try{
    await ctx.use('pulse').whenReady();
    await core.models.save({gateway:{name:provider.name,api:provider.api,apiKey:'isolated-meter-placeholder',baseUrl:`http://127.0.0.1:${port}/v1`,models:[{id:model.id,contextWindow:300000,maxTokens:model.maxTokens,reasoning:model.reasoning,images:Boolean(model.images)}]},defaultModel:model.id,slots:{mind:model.id},compaction:config.compaction});
    const complete=ctx.use('models').complete.bind(ctx.use('models'));
    ctx.use('models').complete=async(request:CompletionRequest)=>{
      while(true){
        const current=totals(),reserved=Buffer.byteLength(request.system+request.input)+request.maxTokens+4096;
        if(fatal||current.inputTokens+current.outputTokens+unknownReserved+reserved>tokenLimit){fatal??='token_budget';await save();throw Error('STOP_ALL_REAL_CALLS');}
        wire={};const start=performance.now();let reply:string|undefined,failure:unknown;
        try{reply=await complete({...request,timeoutMs:ceilingMs});}catch(error){failure=error;}
        await new Promise(resolve=>setTimeout(resolve,25));
        if(wire.inputTokens==null||wire.outputTokens==null)unknownReserved+=reserved;
        const durationMs=performance.now()-start;
        const visibleTokens=wire.outputTokens==null||wire.reasoningTokens==null?null:wire.outputTokens-wire.reasoningTokens;
        const visibleSeconds=wire.firstTextMs==null||wire.finishMs==null?null:(wire.finishMs-wire.firstTextMs)/1000;
        const generationSeconds=wire.firstTokenMs==null||wire.finishMs==null?null:(wire.finishMs-wire.firstTokenMs)/1000;
        const row={kind,sample,httpStatus:wire.httpStatus??null,elapsedMs:durationMs,firstTokenMs:wire.firstTokenMs??null,firstTextMs:wire.firstTextMs??null,generationMs:wire.finishMs==null||wire.firstTokenMs==null?null:wire.finishMs-wire.firstTokenMs,visibleTokens,visibleTokensPerSecond:visibleTokens!=null&&visibleSeconds!=null&&visibleSeconds>0?visibleTokens/visibleSeconds:null,outputTokensPerSecond:generationSeconds!=null&&generationSeconds>0?wire.outputTokens/generationSeconds:null,inputTokens:wire.inputTokens??null,outputTokens:wire.outputTokens??null,reasoningTokens:wire.reasoningTokens??null,finishReason:wire.finishReason??null,transportFailure:wire.transportFailure??false,errorClass:failure instanceof Error?failure.name:null,maxTokens:request.maxTokens};
        requests.push(row);console.log(JSON.stringify({event:'request',...row}));await save();
        if(wire.httpStatus===429&&!fatal){rateLimitedSince??=performance.now();if(performance.now()-rateLimitedSince>=600000){fatal='continuous_rate_limit';await save();throw Error('STOP_ALL_REAL_CALLS');}const delay=Math.min(30000,600000-(performance.now()-rateLimitedSince));await new Promise(resolve=>setTimeout(resolve,delay));continue;}
        rateLimitedSince=null;
        if(wire.httpStatus!==200||wire.transportFailure){fatal??='gateway_unavailable';await save();throw Error('STOP_ALL_REAL_CALLS');}
        if(wire.inputTokens==null||wire.outputTokens==null){fatal??='missing_usage';await save();throw Error('STOP_ALL_REAL_CALLS');}
        if(failure)throw failure;
        return reply;
      }
    };
    return{core,ctx,db,close:async()=>{db.close();await core.close();await rm(root,{recursive:true,force:true});}};
  }catch(error){db.close();await core.close();await rm(root,{recursive:true,force:true});throw error;}
}
try{
  kind='longOutput';
  for(sample=1;sample<=3;sample++){
    const f=await fixture(),first=requests.length;let errorClass:string|null=null;
    try{
      try{await f.ctx.use('models').complete({slot:'mind',system:prompts.system,input:prompts.longOutput,maxTokens:6000,timeoutMs:ceilingMs,signal:AbortSignal.timeout(ceilingMs)});}catch(error){if(!(error instanceof CompletionLengthError))throw error;errorClass=error.name;}
      const rows=requests.slice(first),last=rows.at(-1)!;
      const valid=last.httpStatus===200&&last.outputTokens>=3000&&last.firstTextMs!=null&&last.outputTokensPerSecond>0;
      samples.push({kind,sample,valid,requests:rows.length,requestIndices:rows.map((_,i)=>first+i),expectedLengthTermination:errorClass==='CompletionLengthError'});await save();
    }finally{await f.close();}
  }
  kind='compaction';
  for(sample=1;sample<=3;sample++){
    const f=await fixture(),first=requests.length;
    try{
      const messages=Array.from({length:48},(_,i)=>[{role:'user',content:`Synthetic turn ${i}: continue /synthetic/queue.ts. Unresolved E_SYNTH_ACK; next node scripts/verify-queue.js. `+'a '.repeat(5000),timestamp:i*2},{role:'assistant',content:`Synthetic turn ${i}: the durable acknowledgement follows the committed write; recovery verification remains open.`,timestamp:i*2+1}]).flat();
      const start=performance.now();
      const result=await mindCompaction(f.db,f.ctx,ceilingMs).beforeCompact!({reason:'manual',messages,entries:[],firstKept:1 as never}as any,{taskId:`long-summary-${sample}`,conversationId:1,memo:async()=>undefined}as any,{...BACKGROUND_CONTEXT,abortSignal:AbortSignal.timeout(ceilingMs)}as any);
      const elapsedMs=performance.now()-start,rows=requests.slice(first),degraded=!result||!('summary'in result)||result.summary.includes('Checkpoint produced without a model');
      samples.push({kind,sample,elapsedMs,sourceMessages:messages.length,userAssistantPairs:48,repeatedWordTokens:240000,sourceBytes:Buffer.byteLength(cleanTranscript(messages as any)),requests:rows.length,leafSegments:Math.max(0,rows.length-1),mergeRequests:rows.length>1?1:0,requestIndices:rows.map((_,i)=>first+i),degraded,retainedUnresolvedMarker:!!result&&'summary'in result&&result.summary.includes('E_SYNTH_ACK'),valid:!degraded&&rows.every(r=>r.httpStatus===200&&r.finishReason==='stop')});
      console.log(JSON.stringify({event:'sample',...samples.at(-1)}));await save();
      if(fatal)throw Error('STOP_ALL_REAL_CALLS');
    }finally{await f.close();}
  }
  if(samples.some(r=>!r.valid))process.exitCode=1;
}catch(error){fatal??=error instanceof Error?error.message:'calibration_failed';console.log(JSON.stringify({event:'stopped',reason:fatal}));process.exitCode=1;}
finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  const after=await stat(configPath);if(after.mtimeMs!==before.mtimeMs||after.size!==before.size){fatal??='nightly_configuration_changed';process.exitCode=1;}
  await save();
}
