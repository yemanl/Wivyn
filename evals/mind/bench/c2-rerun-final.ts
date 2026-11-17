import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { c2RerunMarkdown } from './c2-accounting-results.js';

const items=['backbone','brier','experiences','introspection-model'];
const reports=await Promise.all(items.map(async item=>JSON.parse(await readFile(`evals/mind/bench/results/c2-rerun-${item}.json`,'utf8'))));
const baselines=await Promise.all(items.slice(0,3).map(async item=>JSON.parse(await readFile(`evals/mind/bench/results/c2-accounting-${item}.json`,'utf8'))));
const usage:Record<string,any>={};
for(const report of reports)for(const [model,row] of Object.entries(report.usageByModel) as [string,any][]){
 const total=usage[model]??={requests:0,knownInputTokens:0,knownOutputTokens:0,knownReasoningTokens:0,unknownUsageRequests:0,reasoningUnknown:false,reserved:0};
 total.reasoningUnknown ||= row.reasoningTokens===null;total.requests+=row.requests;total.knownInputTokens+=row.inputTokens;total.knownOutputTokens+=row.outputTokens;total.knownReasoningTokens+=row.knownReasoningTokens??row.reasoningTokens??0;total.unknownUsageRequests+=row.unknownUsageRequests;total.reserved+=row.reserved;
}
for(const total of Object.values(usage)){total.exactInputTokens=total.unknownUsageRequests?null:total.knownInputTokens;total.exactOutputTokens=total.unknownUsageRequests?null:total.knownOutputTokens;total.exactReasoningTokens=total.reasoningUnknown?null:total.knownReasoningTokens;}
const groups:Record<string,any>={};
for(const report of reports)for(const [id,instance] of Object.entries(report.accounting) as [string,any][]){
 const arm=report.item+'/'+(report.item==='experiences'?id.includes('-A-')?'A':'B':'all');
 const group=groups[arm]??={instances:0,nonemptyDispositions:0,heldDispositions:0,nonemptyStances:0,nonemptyNarrative:0,nonemptyRelationship:0};
 group.instances++;group.nonemptyDispositions+=Number((instance.final.dispositions.candidate??0)+(instance.final.dispositions.held??0)>0);group.heldDispositions+=Number((instance.final.dispositions.held??0)>0);group.nonemptyStances+=Number(Object.values(instance.final.stances).some(n=>Number(n)>0));group.nonemptyNarrative+=Number(instance.final.latestNarrativePresent);group.nonemptyRelationship+=Number(instance.final.latestRelationshipPresent);
}
const different=reports.find(r=>r.item==='experiences')!,alternate=reports.find(r=>r.item==='introspection-model')!;
const distanceComparison=Object.fromEntries(Object.keys(different.metrics??{}).map(key=>{
 const a=different.metrics[key],b=alternate.metrics?.[key];
 return[key,{differentExperience:a,alternateIntrospection:b??null,largerMean:a?.mean==null||b?.mean==null?'not measured':a.mean===b.mean?'equal':a.mean>b.mean?'different experience':'alternate introspection'}];
}));
const result={issue:'WIVYN-206',productionSource:'1e12804',complete:reports.every(r=>r.complete&&r.rows.length===5&&!r.rows.some((row:any)=>row.reason)),usageByModel:usage,tokenLimit:100000000,knownInputOutputTokens:Object.values(usage).reduce((s,r)=>s+r.knownInputTokens+r.knownOutputTokens,0),reserved:Object.values(usage).reduce((s,r)=>s+r.reserved,0),nonemptyInstances:groups,distanceComparison,items:reports.map(r=>({item:r.item,estimate:r.estimate,estimateByModel:r.estimateByModel,actualByModel:r.usageByModel,retainedSamples:r.retainedSamples,sampleFiles:r.sampleFiles,errors:r.rows.filter((row:any)=>row.reason)}))};
const encoded=JSON.stringify(result,null,2)+'\n';assert.ok(Buffer.byteLength(encoded)<=1000000);
await writeFile('evals/mind/bench/results/c2-rerun-summary.json',encoded);
let markdown=c2RerunMarkdown(reports,baselines);
markdown+='\nNonempty final ledgers:\n\n| Arm | Instances | Dispositions | Held | Stances | Narrative | Relationship |\n| --- | --- | --- | --- | --- | --- | --- |\n';
for(const [arm,row] of Object.entries(groups))markdown+=`| ${arm} | ${row.instances} | ${row.nonemptyDispositions} | ${row.heldDispositions} | ${row.nonemptyStances} | ${row.nonemptyNarrative} | ${row.nonemptyRelationship} |\n`;
markdown+='\nDistances, mean ± population SD [min–max], across five repetitions:\n\n| Metric | Different experience | Alternate introspection | Larger mean |\n| --- | --- | --- | --- |\n';
const format=(row:any)=>row?.mean==null?'not measured':`${row.mean.toFixed(6)} ±${row.populationSD.toFixed(6)} [${row.min.toFixed(6)}–${row.max.toFixed(6)}], n=${row.n}`;
for(const [metric,row] of Object.entries(distanceComparison))markdown+=`| ${metric} | ${format(row.differentExperience)} | ${format(row.alternateIntrospection)} | ${row.largerMean} |\n`;
markdown+='\nModel usage (reasoning is already included in output; unknown totals remain null):\n\n| Model | Requests | Known input | Known output | Known reasoning | Unknown requests | Reservation |\n| --- | --- | --- | --- | --- | --- | --- |\n';
for(const [model,row] of Object.entries(usage))markdown+=`| ${model} | ${row.requests} | ${row.knownInputTokens} | ${row.knownOutputTokens} | ${row.knownReasoningTokens} | ${row.unknownUsageRequests} | ${row.reserved} |\n`;
markdown+=`\nKnown input+output ${result.knownInputOutputTokens}, unknown reservation ${result.reserved}, fuse accounting ${result.knownInputOutputTokens+result.reserved}/${result.tokenLimit}. Report completion ${result.complete}; this is not a quality verdict.\n`;
await writeFile(process.argv[2]??'/tmp/wivyn-c2-final.md',markdown);
console.log(encoded);
