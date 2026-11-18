import assert from 'node:assert/strict';
import { readFile,writeFile } from 'node:fs/promises';
import { aggregateScores } from './mind-step-score.js';

export function usageSummary(rows:any[]){
 return Object.fromEntries([...new Set<string>(rows.map(row=>row.model))].map(model=>{
  const calls=rows.filter(row=>row.model===model),known=(field:string)=>calls.reduce((n,row)=>n+(row[field]??0),0);
  const unknown=calls.filter(row=>row.inputTokens==null||row.outputTokens==null);
  return [model,{requests:calls.length,inputTokens:known('inputTokens'),outputTokens:known('outputTokens'),knownReasoningTokens:known('reasoningTokens'),reasoningTokens:calls.some(row=>row.reasoningTokens==null)?null:known('reasoningTokens'),unknownUsageRequests:unknown.length,reserved:unknown.reduce((n,row)=>n+(row.reservation??0),0),exactInputTokens:unknown.length?null:known('inputTokens'),exactOutputTokens:unknown.length?null:known('outputTokens')}];
 }));
}
async function boundedWrite(path:string,value:unknown){const text=JSON.stringify(value,null,2)+'\n';assert.ok(Buffer.byteLength(text)<=1000000,`aggregate_exceeds_1MB: ${path}`);await writeFile(path,text);}
const [kind,input,output]=process.argv.slice(2);if(!kind||!input||!output)throw Error('usage: batch15-report.ts step|batch input output');
const raw=JSON.parse(await readFile(input,'utf8'));
if(kind==='step'){
 const byCase=Object.fromEntries(raw.models.map((model:string)=>[model,Object.fromEntries([...new Set<string>(raw.results.filter((r:any)=>r.model===model).map((r:any)=>r.case))].map(id=>{
  const rows=raw.results.filter((row:any)=>row.model===model&&row.case===id),fields=[...new Set<string>(rows.flatMap((row:any)=>Object.keys(row.fields)))];
  const total=rows.reduce((n:number,row:any)=>n+(row.perspective?.total??0),0),correct=rows.reduce((n:number,row:any)=>n+(row.perspective?.correct??0),0),unknown=rows.reduce((n:number,row:any)=>n+(row.perspective?.unknown??0),0);
  return [id,{completed:rows.length,planned:5,fields:Object.fromEntries(fields.map(field=>[field,aggregateScores(rows.filter((row:any)=>row.fields[field]).map((row:any)=>row.fields[field]))])),perspective:{correct,total,unknown,rate:total?correct/total:null}}];
 }))]));
 for(const model of raw.models){const p=raw.aggregate[model].perspective;p.rate=p.total?p.correct/p.total:null;}
 await boundedWrite(output,{issue:raw.issue,fake:raw.fake,machine:raw.machine,source:raw.source,elapsedMs:raw.elapsedMs,caseCount:raw.caseCount,repetitionsPerModel:5,models:raw.models,aggregate:raw.aggregate,byCase,failures:raw.failures,usageByModel:usageSummary(raw.usage),method:'Production fixtures and recorded output-schema replays are separate fields. Attribution is judged by Terra per generated episode/fact/expectation; empty outputs have no denominator, unknown judgments are not correct. Failed trials are listed, not replaced or scored as successful.'});
}else if(kind==='batch'){
 const items=[...new Set<string>(raw.calls.map((row:any)=>row.item))];
 const known=raw.calls.reduce((n:number,row:any)=>n+(row.inputTokens??0)+(row.outputTokens??0),0),reserved=raw.calls.filter((row:any)=>row.inputTokens==null||row.outputTokens==null).reduce((n:number,row:any)=>n+(row.reservation??0),0);
 await boundedWrite(output,{batch:15,tokenLimit:raw.tokenLimit,fatal:raw.fatal,knownInputOutputTokens:known,unknownReserved:reserved,fuseAccountedTokens:known+reserved,usageByModel:usageSummary(raw.calls),usageByIssue:Object.fromEntries(items.map(item=>[item,usageSummary(raw.calls.filter((row:any)=>row.item===item))])),reasoningNote:'Reasoning is included in output tokens and is never added again. Unknown usage retains the full reservation; exact totals remain null.'});
}else throw Error('unknown_report_kind');
