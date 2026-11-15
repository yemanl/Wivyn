import { readFile,mkdtemp,rm,writeFile } from 'node:fs/promises';
import { homedir,tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { defineModule,type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { DatabaseSync } from 'node:sqlite';
import { introspection } from '../../../apps/core/src/modules/pulse/introspection.js';
import { sleepConsolidation } from '../../../apps/core/src/modules/pulse/consolidation.js';
import { sleepReview } from '../../../apps/core/src/modules/pulse/review.js';
import { wakingPresence } from '../../../apps/core/src/modules/pulse/presence.js';
import { MIND_TIMEOUT_MS } from '../../../apps/core/src/modules/pulse/completion.js';
import { COMPACTION_TIMEOUT_MS, cleanTranscript, mindCompaction } from '../../../apps/core/src/modules/pulse/compaction.js';
import { BACKGROUND_CONTEXT } from '../../../apps/core/src/runtime/module.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';
const config=JSON.parse(await readFile(join(homedir(),'.wivyn-nightly/config.json'),'utf8'));
const ref=config.defaultModel,provider=config.providers.find((p:any)=>p.id===ref.provider);
if(ref.modelId!=='codex/gpt-6-luna'||new URL(provider.baseUrl).hostname!=='127.0.0.1')throw Error('unexpected_configuration');
let wire:any={};let fatal=false;
let kind='';let sample=0;const results:any[]=[];
const estimates:Record<string,{requests:number;tokens:number}>={introspection:{requests:12,tokens:150000},consolidation:{requests:12,tokens:180000},review:{requests:12,tokens:180000},waking:{requests:12,tokens:100000},compaction:{requests:12,tokens:250000},'long-compaction':{requests:10,tokens:900000}};
const operations:{kind:string;elapsedMs:number}[]=[];
const output=process.argv[2]??'/tmp/wivyn-luna-calibration.json';
const save=()=>writeFile(output,JSON.stringify({model:ref.modelId,estimates,results,operations,fatal},null,2)+'\n');
const server=createServer(async(req,res)=>{
 try{
 if(fatal){res.writeHead(503);res.end('{}');return;}
 const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks);
 const headers=new Headers();for(const[k,v]of Object.entries(req.headers))if(typeof v==='string'&&!['host','connection','content-length','accept-encoding'].includes(k))headers.set(k,v);
 headers.set('authorization',`Bearer ${provider.apiKey}`);
 const controller=new AbortController();res.on('close',()=>{if(!res.writableEnded)controller.abort();});
 const upstream=await fetch(new URL(req.url!,new URL(provider.baseUrl).origin),{method:'POST',headers,body,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(300000)])});
 wire.httpStatus=upstream.status;if([401,403].includes(upstream.status))fatal=true;
 res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'text/event-stream'});
 let text='';const decoder=new TextDecoder();if(upstream.body)for await(const c of upstream.body){text+=decoder.decode(c,{stream:true});res.write(c);}
 for(const line of text.split('\n'))if(line.startsWith('data:'))try{const p=JSON.parse(line.slice(5));if(p.usage){wire.inputTokens=p.usage.prompt_tokens;wire.outputTokens=p.usage.completion_tokens;wire.reasoningTokens=p.usage.completion_tokens_details?.reasoning_tokens??null;}for(const c of p.choices??[])if(c.finish_reason)wire.finishReason=c.finish_reason;}catch{}
 res.end();
 }catch{fatal=true;wire.transportFailure=true;res.writeHead(502);res.end('{}');}
});
await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const addr=server.address() as {port:number};
const root=await mkdtemp(join(tmpdir(),'wivyn-luna-smoke-'));let ctx!:ModuleContext;
const core=await openCore(root,{off:['title'],extra:[defineModule(c=>({name:'smoke-observer',start(){ctx=c;}}))]});
try{
 await core.models.save({...config,providers:[{...provider,apiKey:'isolated-meter-placeholder',baseUrl:`http://127.0.0.1:${addr.port}/v1`}]});
 const db=new DatabaseSync(join(root,'data/modules/pulse/pulse.sqlite'));
 const pulse=ctx.use('pulse');await pulse.whenReady();
 const conversationId=(await core.conversations.create({conversationId:crypto.randomUUID()})).conversationId;
 const now=Date.now(),quote='The queue acknowledges only after the write commits.';
 for(let i=0;i<3;i++){
 const requestId=`synthetic-request-${i}`;
 const prepared=ctx.use('memory').propose({op:'add',kind:'episode',title:'Synthetic queue recovery',content:'I verified durable queue acknowledgement after a committed write.',whenToRecall:'Checking synthetic queue durability',source:'observed',confidence:3,evidence:[{requestId,role:'owner',text:quote}],triggers:['queue'],links:[]},{conversationId:`synthetic-window-${i}`,turns:[{requestId,entry:i,owner:quote,wivyn:'I verified recovery.'}],now:now-i*86400000,scope:null,valence:0,arousal:0,salience:0.8});
 if(prepared.rejected.length)throw Error('seed_rejected');await pulse.commit({origin:'owner',summary:'Synthetic evaluation evidence',ops:prepared.ops});
 }
 await pulse.commit({origin:'owner',summary:'Synthetic waking source',ops:[{module:'pulse',op:'curiosities',id:'["synthetic-curiosity"]',before:null,after:{id:'synthetic-curiosity',question:'How does the queue recover acknowledgements after interruption?',origin_conversation:null,origin_request:null,intensity:1,status:'open',exploration:null,created_at:now,updated_at:now}}]});
 const original=ctx.use('models').complete.bind(ctx.use('models'));
 ctx.use('models').complete=async request=>{
 const rows=results.filter(r=>r.kind===kind),estimate=estimates[kind]!;
 const total=results.reduce((sum,r)=>sum+(r.inputTokens??0)+(r.outputTokens??0),0);
 if(fatal||results.length>=200||total>=3000000||rows.length>=estimate.requests*1.5||rows.reduce((sum,r)=>sum+(r.inputTokens??0)+(r.outputTokens??0),0)>=estimate.tokens*1.5)throw Error('live_budget_stopped');
 wire={};const start=performance.now();let success=false,errorClass:string|null=null;
 try{const text=await original(request);success=text!==undefined;return text;}
 catch(error){errorClass=error instanceof Error?error.name:'unknown';throw error;}
 finally{await new Promise(r=>setTimeout(r,50));const row={kind,sample,success,errorClass,elapsedMs:performance.now()-start,...wire};results.push(row);console.log(JSON.stringify(row));if(wire.httpStatus!==200||wire.inputTokens==null||wire.outputTokens==null)fatal=true;await save();if(fatal)throw Error('STOP_ALL_REAL_CALLS');}
 };
 const adapter={commit:pulse.commit.bind(pulse)} as any;
 const summarize=async(messages:any[],timeoutMs:number)=>{const start=performance.now();const result=await mindCompaction(db,ctx,timeoutMs).beforeCompact({reason:'manual',messages,entries:[],firstKept:1 as never},{taskId:`summary-${sample}`,conversationId:1,memo:async()=>undefined} as any,BACKGROUND_CONTEXT);if(!result||!('summary'in result)||result.summary.includes('Checkpoint produced without a model'))throw Error('degraded_compaction');operations.push({kind,elapsedMs:performance.now()-start});await save();};
 try{
 for(sample=1;sample<=5;sample++){
 kind='introspection';const requestId=`introspection-${sample}`;
 await introspection(db,ctx,adapter).run({id:requestId,kind:'introspect',conversationId,signal:new AbortController().signal,checkpoint(){},runs:[{requestId,entry:sample,throughEntry:sample,text:quote,tokens:100,owner:quote+' We verified recovery using a temporary database.',wivyn:'I verified recovery and retained the committed write.',attachments:false}]});
 const rejected=JSON.parse(String(db.prepare("SELECT rejected FROM changesets WHERE request_id=?").get(requestId)?.rejected??'[]'));
 if(rejected.some((r:any)=>['invalid_introspection_object','model_output_truncated'].includes(r.reason)))throw Error('invalid_introspection');
 for(const [name,phase]of [['consolidation',sleepConsolidation(ctx)],['review',sleepReview(ctx,()=>db)],['waking',wakingPresence(()=>db,ctx,()=>adapter).phase]] as const){
 kind=name;const draft=await phase.plan({id:`synthetic-night-${sample}`,phase:phase.phase,changesetId:crypto.randomUUID(),since:now-10*86400000,now:ctx.now(),signal:new AbortController().signal,modelNeeded:true});
 if(draft.rejected?.some(r=>['expected_reflections_array','invalid_review_object','invalid_waking_output','model_output_truncated'].includes(r.reason)))throw Error(`invalid_${name}`);
 await pulse.commit({origin:'sleep',summary:`Synthetic ${name} validation`,ops:draft.ops,rejected:draft.rejected??[]});
 }
 kind='compaction';await summarize([{role:'user',content:`Synthetic sample ${sample}. Fix /synthetic/queue.ts, unresolved E_SYNTH_ACK; next run node scripts/verify-queue.js.`,timestamp:0}],COMPACTION_TIMEOUT_MS);
 }
 kind='long-compaction';sample=1;
 const natural=process.argv.includes('--natural');const words=natural?'apple river stone cloud garden window notebook bridge forest morning ':'a ';
 const messages=Array.from({length:48},(_,index)=>[
  {role:'user',content:`Synthetic turn ${index}: continue /synthetic/queue.ts. Unresolved E_SYNTH_ACK; next node scripts/verify-queue.js. `+words.repeat(natural?500:5000),timestamp:index*2},
  {role:'assistant',content:`Synthetic turn ${index}: the durable acknowledgement still follows the committed write; recovery verification remains open.`,timestamp:index*2+1},
 ]).flat();
 console.log(JSON.stringify({longSourceBytes:Buffer.byteLength(cleanTranscript(messages as any)),sourceMessages:messages.length,repeatedWordTokens:240000}));
 await summarize(messages,300000);
 }finally{db.close();}
}finally{await core.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await rm(root,{recursive:true,force:true});}
