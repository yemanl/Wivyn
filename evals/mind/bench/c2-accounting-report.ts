import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compactC2Accounting, c2RerunMarkdown } from './c2-accounting-results.js';

const item=process.argv[2]!,directory=process.argv[3]!;
const order=['backbone','brier','experiences','introspection-model'];assert.ok(order.includes(item));
const report=JSON.parse(await readFile(join(directory,`${item}.json`),'utf8'));assert.equal(report.issue,'WIVYN-206');
const result=compactC2Accounting(report),retained=result.retained;delete result.retained;
result.rejectionExamples={};
result.method=result.method.replace('No model text retained except at most three synthetic examples per rejection reason across this item.','Rejection sample text is omitted.');
result.method+=' WIVYN-206 adds sleep1/4 observation, per-candidate position counts, all malformed JSON/retry outputs and at most five missed-settlement inputs/outputs. Only those required synthetic samples and every judge/production label disagreement retain raw text, in separate bounded files.';
const ledger=JSON.parse(await readFile(join(directory,'ledger.json'),'utf8'));
result.usageByModel=Object.fromEntries([...new Set<string>(ledger.calls.filter((r:any)=>r.item===item).map((r:any)=>r.model))].map(model=>{
 const rows=ledger.calls.filter((r:any)=>r.item===item&&r.model===model);return[model,{requests:rows.length,inputTokens:rows.reduce((s:number,r:any)=>s+(r.inputTokens??0),0),outputTokens:rows.reduce((s:number,r:any)=>s+(r.outputTokens??0),0),knownReasoningTokens:rows.reduce((s:number,r:any)=>s+(r.reasoningTokens??0),0),reasoningTokens:rows.some((r:any)=>r.reasoningTokens==null)?null:rows.reduce((s:number,r:any)=>s+r.reasoningTokens,0),unknownUsageRequests:rows.filter((r:any)=>r.inputTokens==null||r.outputTokens==null).length,reserved:rows.filter((r:any)=>r.inputTokens==null||r.outputTokens==null).reduce((s:number,r:any)=>s+r.reservation,0)}];
}));
const samples=[...(retained?.badJson??[]).map((value:any)=>({kind:value.incompleteStream?'incompleteJson':'badJson',...value})),...(retained?.missedSettlements??[]).map((value:any)=>({kind:'missedSettlement',...value}))];
result.retainedSamples={badJson:retained?.badJson?.filter((r:any)=>!r.incompleteStream).length??0,incompleteJson:retained?.badJson?.filter((r:any)=>r.incompleteStream).length??0,recoveredJson:retained?.badJson?.filter((r:any)=>r.retry?.validJson).length??0,missedSettlements:retained?.missedSettlements?.length??0};
result.sampleFiles=[];
let chunk:any[]=[];async function flush(){if(!chunk.length)return;const name=`c2-rerun-${item}-samples-${result.sampleFiles.length+1}.json`,encoded=JSON.stringify(chunk,null,2)+'\n';assert.ok(Buffer.byteLength(encoded)<=1000000);await writeFile(join('evals/mind/bench/results',name),encoded);result.sampleFiles.push(name);chunk=[];}
for(const sample of samples){if(Buffer.byteLength(JSON.stringify([...chunk,sample],null,2))>900000)await flush();chunk.push(sample);}await flush();
const encoded=JSON.stringify(result,null,2)+'\n';assert.ok(Buffer.byteLength(encoded)<=1000000);
await writeFile(`evals/mind/bench/results/c2-rerun-${item}.json`,encoded);
const baseline=item==='introspection-model'?[]:[JSON.parse(await readFile(`evals/mind/bench/results/c2-accounting-${item}.json`,'utf8'))];
await writeFile(join(directory,`${item}-report.md`),c2RerunMarkdown([result],baseline)+`\nEstimate: ${JSON.stringify(result.estimate)}. Actual by model: ${JSON.stringify(result.usageByModel)}. Shared input+output fuse 100,000,000; cumulative ${JSON.stringify(result.cumulative)}.\n`);
console.log(JSON.stringify({item,bytes:Buffer.byteLength(encoded),complete:result.complete,instances:Object.keys(result.accounting),samples:result.retainedSamples,usage:result.usageByModel}));
