import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { boundedSampleParts } from './bounded-samples.js';
import { compactC2Accounting, c2RerunMarkdown } from './c2-accounting-results.js';

const item=process.argv[2]!,directory=process.argv[3]!,artifactDirectory=process.argv[4]??'evals/mind/bench/results';
await mkdir(artifactDirectory,{recursive:true});
const order=['backbone','brier','experiences','introspection-model'];assert.ok(order.includes(item));
const report=JSON.parse(await readFile(join(directory,`${item}.json`),'utf8'));assert.ok(['WIVYN-213','WIVYN-219'].includes(report.issue));
const prefix=report.issue==='WIVYN-219'?'c2-terra':'c2-chinese';
const result=compactC2Accounting(report),retained=result.retained;delete result.retained;
result.rejectionExamples={};
result.method=result.method.replace('No model text retained except at most three synthetic examples per rejection reason across this item.','Rejection sample text is omitted.');
result.method+=' Current C2 run records sleep1/4 observation, per-candidate position counts, all malformed JSON/retry outputs and bounded missed-settlement inputs/outputs. Only required synthetic samples, incomplete backbone sequences and every judge/production label disagreement retain raw text, in separate bounded files. Missed settlements mean no matching settlement in the reporting turn, not necessarily permanent nonsettlement.';
const ledger=JSON.parse(await readFile(join(directory,'ledger.json'),'utf8'));
result.usageByModel=Object.fromEntries([...new Set<string>(ledger.calls.filter((r:any)=>r.item===report.issue+':'+item).map((r:any)=>r.model))].map(model=>{
 const rows=ledger.calls.filter((r:any)=>r.item===report.issue+':'+item&&r.model===model);return[model,{requests:rows.length,inputTokens:rows.reduce((s:number,r:any)=>s+(r.inputTokens??0),0),outputTokens:rows.reduce((s:number,r:any)=>s+(r.outputTokens??0),0),knownReasoningTokens:rows.reduce((s:number,r:any)=>s+(r.reasoningTokens??0),0),reasoningTokens:rows.some((r:any)=>r.reasoningTokens==null)?null:rows.reduce((s:number,r:any)=>s+r.reasoningTokens,0),unknownUsageRequests:rows.filter((r:any)=>r.inputTokens==null||r.outputTokens==null).length,reserved:rows.filter((r:any)=>r.inputTokens==null||r.outputTokens==null).reduce((s:number,r:any)=>s+r.reservation,0),exactInputTokens:rows.some((r:any)=>r.inputTokens==null)?null:rows.reduce((s:number,r:any)=>s+r.inputTokens,0),exactOutputTokens:rows.some((r:any)=>r.outputTokens==null)?null:rows.reduce((s:number,r:any)=>s+r.outputTokens,0),exactReasoningTokens:rows.some((r:any)=>r.reasoningTokens==null)?null:rows.reduce((s:number,r:any)=>s+r.reasoningTokens,0)}];
}));
const disagreements=result.rows.flatMap((row:any)=>(row.labelDisagreements??[]).map((value:any)=>({kind:'settlementLabelDisagreement',rep:row.rep,...value})));
for(const row of result.rows)delete row.labelDisagreements;
const samples=[...disagreements,...(retained?.incompleteBackbone??[]).map((value:any)=>({kind:'incompleteBackbone',...value})),...(retained?.badJson??[]).map((value:any)=>({kind:value.incompleteStream?'incompleteJson':'badJson',...value})),...(retained?.missedSettlements??[]).map((value:any)=>({kind:'missedSettlement',...value}))];
result.retainedSamples={badJson:retained?.badJson?.filter((r:any)=>!r.incompleteStream).length??0,incompleteJson:retained?.badJson?.filter((r:any)=>r.incompleteStream).length??0,recoveredJson:retained?.badJson?.filter((r:any)=>r.retry?.validJson).length??0,missedSettlements:retained?.missedSettlements?.length??0,incompleteBackbone:retained?.incompleteBackbone?.length??0,labelDisagreements:disagreements.length};
result.sampleFiles=[];
let chunk:any[]=[];async function flush(){if(!chunk.length)return;const name=`${prefix}-${item}-samples-${result.sampleFiles.length+1}.json`,encoded=JSON.stringify(chunk,null,2)+'\n';assert.ok(Buffer.byteLength(encoded)<=1000000);await writeFile(join(artifactDirectory,name),encoded);result.sampleFiles.push(name);chunk=[];}
result.sampleFragmentFormat='Draft json-text-v1: group sampleFragment rows by sampleId, order by part, join jsonText, verify SHA-256, then JSON.parse. Counts refer to original samples, not fragment rows.';
for(const [index,value] of samples.entries())for(const sample of boundedSampleParts(value,`${item}:${index+1}`)){if(Buffer.byteLength(JSON.stringify([...chunk,sample],null,2))>900000)await flush();chunk.push(sample);}await flush();
if(Buffer.byteLength(JSON.stringify(result,null,2))>1000000){
 const series=Object.entries(result.accounting).map(([instance,row]:[string,any])=>{
  const record={instance,days:row.days,sleepInputs:row.sleepInputs,retainedPhase1:row.retainedPhase1};
  delete row.days;delete row.sleepInputs;delete row.retainedPhase1;return record;
 });
 result.accountingSeriesFiles=[];let page:any[]=[];
 const flushSeries=async()=>{if(!page.length)return;const name=`${prefix}-${item}-series-${result.accountingSeriesFiles.length+1}.json`,text=JSON.stringify(page,null,2)+'\n';assert.ok(Buffer.byteLength(text)<=1000000);await writeFile(join(artifactDirectory,name),text);result.accountingSeriesFiles.push(name);page=[];};
 for(const record of series){if(Buffer.byteLength(JSON.stringify([...page,record],null,2))>900000)await flushSeries();page.push(record);}await flushSeries();
 result.accountingSeriesFormat='Per-instance numeric day/night/phase1 series, keyed by instance; stage and final aggregates remain in this file.';
}
const encoded=JSON.stringify(result,null,2)+'\n';assert.ok(Buffer.byteLength(encoded)<=1000000);
await writeFile(join(artifactDirectory,`${prefix}-${item}.json`),encoded);
const baseline=[JSON.parse(await readFile(`evals/mind/bench/results/${report.issue==='WIVYN-219'?'c2-chinese':'c2-rerun'}-${item}.json`,'utf8'))];
await writeFile(join(directory,`${item}-report.md`),c2RerunMarkdown([result],baseline)+`\nEstimate: ${JSON.stringify(result.estimate)}; by model: ${JSON.stringify(result.estimateByModel)}. Actual by model: ${JSON.stringify(result.usageByModel)}. Shared input+output fuse 300,000,000; cumulative ${JSON.stringify(result.cumulative)}.\n`);
console.log(JSON.stringify({item,bytes:Buffer.byteLength(encoded),complete:result.complete,instances:Object.keys(result.accounting),samples:result.retainedSamples,usage:result.usageByModel}));
