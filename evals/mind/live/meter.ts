import { createServer } from 'node:http';
import type { ProviderApi } from '@wivyn/protocol';
import { isMeteredRequest, usageOf } from '../../../apps/core/src/testing/eval.js';
export type LiveUsage = { kind:'mind'|'judge'|'conversation';inputTokens:number|null;outputTokens:number|null;cacheRead:number|null;cacheWrite:number|null;httpStatus?:number };
const object=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
function cacheUsage(text:string){
  const payloads:Record<string,unknown>[]=[];
  for(const raw of [text,...text.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim())])try{const parsed=object(JSON.parse(raw));if(parsed)payloads.push(parsed);}catch{}
  let read:number|null=null,write:number|null=null;
  for(const p of payloads){
    const usage=object(p.usage)??object(object(p.response)?.usage)??object(object(p.message)?.usage)??object(p.usageMetadata);
    if(!usage)continue;
    const details=object(usage.prompt_tokens_details)??object(usage.input_tokens_details);
    read=number(usage.cache_read_input_tokens)??number(details?.cached_tokens)??number(usage.cachedContentTokenCount)??read;
    write=number(usage.cache_creation_input_tokens)??write;
  }
  return {cacheRead:read,cacheWrite:write};
}
export async function liveMeter(target:URL,api:ProviderApi){
  const calls:LiveUsage[]=[];
  const server=createServer(async(request,response)=>{
    let text='';let call:LiveUsage|undefined;
    try{
      const chunks:Buffer[]=[];for await(const chunk of request)chunks.push(chunk as Buffer);const body=Buffer.concat(chunks);
      const headers=new Headers();for(const[name,value]of Object.entries(request.headers))if(typeof value==='string'&&!['host','connection','content-length','accept-encoding'].includes(name))headers.set(name,value);
      if(isMeteredRequest(request.method,request.url,api)){
        const raw=body.toString('utf8');const kind=raw.includes('I review a settled batch')?'mind':raw.includes('You evaluate a public synthetic memory test')?'judge':'conversation';
        call={kind,inputTokens:null,outputTokens:null,cacheRead:null,cacheWrite:null};calls.push(call);
      }
      const controller=new AbortController();
      response.on('close',()=>{if(!response.writableEnded)controller.abort();});
      const upstream=await fetch(new URL(request.url??'/',target.origin),{method:request.method??'GET',headers,...body.length?{body}:{},redirect:'error',signal:controller.signal});
      if(call)call.httpStatus=upstream.status;
      response.writeHead(upstream.status,Object.fromEntries([...upstream.headers].filter(([name])=>!['content-encoding','content-length','transfer-encoding'].includes(name))));
      const decoder=new TextDecoder();if(upstream.body)for await(const part of upstream.body){response.write(part);text+=decoder.decode(part,{stream:true});}response.end();
    }catch{if(!response.headersSent)response.writeHead(502);response.end();}
    finally{if(call){const usage=usageOf(text,api);Object.assign(call,{inputTokens:usage?.inputTokens??null,outputTokens:usage?.outputTokens??null,...cacheUsage(text)});}}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('meter_unavailable');
  return{calls,baseUrl:`http://127.0.0.1:${address.port}${target.pathname.replace(/\/$/,'')}`,async close(){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
