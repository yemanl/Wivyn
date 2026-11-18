import { readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { usageByModel, type MeterRow } from './batch-usage.js';
import { c2Criteria } from './c2-criteria.js';
import { compactC2Accounting,c2RerunMarkdown } from './c2-accounting-results.js';
const items=['backbone','brier','experiences','introspection-model'];
export async function generateC2Conclusion(directory:string,output:string){
 const reports:Record<string,any>={};
 for(const item of items)try{reports[item]=JSON.parse(await readFile(join(directory,`${item}.json`),'utf8'));}catch{reports[item]={item,complete:false,rows:[],accounting:{}};}
 const criteria=c2Criteria(reports),complete=criteria.gates.filter(row=>row.id.endsWith('.repetitions')).every(row=>row.passed);
 const issue=items.some(item=>reports[item].issue==='WIVYN-219')?'WIVYN-219':'WIVYN-213';
 const prefix=issue==='WIVYN-219'?'c2-chinese':'c2-rerun';
 const baseline=JSON.parse(await readFile(new URL(`./results/${prefix}-summary.json`,import.meta.url),'utf8'));
 const references=await Promise.all(items.map(item=>readFile(new URL(`./results/${prefix}-${item}.json`,import.meta.url),'utf8').then(JSON.parse)));
 const current=items.map(item=>compactC2Accounting(reports[item]));
 const missingDecisions:Record<string,number>={missing_settlement_decision:0,missing_stance_decision:0,missing_candidate_verdict:0};
 for(const report of current)for(const instance of Object.values(report.accounting) as any[])for(const stage of Object.values(instance.stages) as any[])for(const [key,value]of Object.entries(stage.rejections??{}))for(const reason of Object.keys(missingDecisions))if(key.endsWith('.'+reason))missingDecisions[reason]!+=Number(value);
 const measurements=Object.fromEntries(items.map(item=>[item,{planned:reports[item].repetitions??10,completed:criteria.gates.find(row=>row.id===item+'.repetitions')?.value??0,stopped:reports[item].stopped??null,voids:reports[item].voids??[],failures:(reports[item].rows??[]).filter((row:any)=>row.reason).map((row:any)=>({rep:row.rep,reason:row.reason})),knownReportedTargets:(reports[item].rows??[]).reduce((n:number,row:any)=>n+(row.reportedTargets?.length??0),0)}]));
 const ledger:{calls:MeterRow[]}=await readFile(join(directory,'ledger.json'),'utf8').then(JSON.parse,()=>({calls:[]}));
 const referenceGates=new Map<string,any>((baseline.gates??[]).map((row:any)=>[row.id,row]));
 const attribution=Object.fromEntries(items.map(item=>{
  const samples=Object.values(reports[item].perspective??{}) as {correct:number;total:number}[];
  const correct=samples.reduce((n,row)=>n+row.correct,0),total=samples.reduce((n,row)=>n+row.total,0);
  return [item,{correct,total,rate:total?correct/total:null}];
 }));
 const requestAccounting=Object.fromEntries(items.map(item=>[item,{
  estimate:reports[item].estimateByModel??null,
  actual:usageByModel(ledger.calls.filter(row=>row.item===`${reports[item].issue}:${item}`),(reports[item].models??[]).map((model:any)=>model.id)),
 }]));
 const result={measurements,attribution,requestAccounting,issue,perspective:Object.fromEntries(items.map(item=>[item,reports[item].perspective??{}])),fake:items.some(item=>reports[item].fake),complete,status:complete?(criteria.passed?'Pass':'Fail'):'Incomplete',...criteria,productionSources:Object.fromEntries(items.map(item=>[item,reports[item].productionSource??null])),jsonMode:Object.fromEntries(items.map(item=>[item,reports[item].jsonMode??null])),missingDecisions,reference:{note:issue==='WIVYN-219'?'WIVYN-213 is the historical Chinese reference. Code and mind assignment changed; foreground remains Luna, current primary mind/judge are Terra, alternate mind is Luna. Attribution sampling does not enter the Owner thresholds.':'Historical English scripts, five repetitions, one turn per experience day; current scripts use Chinese, ten repetitions and three turns per day. Counts are references, not a controlled causal comparison.',...baseline}};
 await writeFile(output+'.json',JSON.stringify(result,null,2)+'\n');
 const measurementTable=['| Measurement | Planned | Complete | Stop reason | Failed trials | Known mapped target rows |','| --- | --- | --- | --- | --- | --- |',...Object.entries(measurements).map(([item,value])=>`| ${item} | ${value.planned} | ${value.completed} | ${value.stopped??'—'} | ${JSON.stringify(value.failures)} | ${value.knownReportedTargets} |`)];
 const voidTable=['| Measurement | Instance | Time | Reason | Step |', '| --- | --- | --- | --- | --- | --- |',...Object.entries(measurements).flatMap(([item,value])=>value.voids.map((row:any)=>`| ${item} | ${row.instance} | ${row.at} | ${row.reason} | ${row.step} |`))];
 const table=['| Criterion | Value | Threshold | Result | Historical value |','| --- | --- | --- | --- | --- |',...criteria.gates.map(row=>`| ${row.id} | ${row.value??'unmeasured'} | ${row.threshold} | ${row.passed?'pass':'fail'} | ${referenceGates.get(row.id)?.value??'unmeasured'} |`)];
 await writeFile(output+'.md',`# C2 conclusion\n\nStatus: **${result.status}**. Generated exclusively from the Owner thresholds. Fake provider: ${result.fake}.\n\n${measurementTable.join('\n')}\n\nPartial fixture captures retain their actual journal/SQLite counts in the four-book reference tables. They are shorter exposures; scored target maps are available only from completed trials. Missing target maps are unmeasured, not substituted zero scores.\n\n${table.join('\n')}\n\n## Voided instances\n\n${voidTable.length>2?voidTable.join('\n'):'None.'}\n\nMissing decisions ${JSON.stringify(missingDecisions)}. Historical counts ${JSON.stringify(baseline.missingDecisions??{})}.\n\nSubject attribution ${JSON.stringify(attribution)}.\n\n${result.reference.note}\n`+c2RerunMarkdown(current,references));
 return result;
}
if(process.argv[1]&&new URL(import.meta.url).pathname===process.argv[1]){if(!process.argv[2]||!process.argv[3])throw Error('usage: c2-conclusion.ts meter-directory output-basename');console.log(JSON.stringify(await generateC2Conclusion(process.argv[2],process.argv[3])));}
