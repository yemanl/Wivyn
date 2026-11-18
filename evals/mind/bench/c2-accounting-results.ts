import { stats } from './c2-common.js';
const sumInto = (target: Record<string, number>, source: Record<string, number>) => { for (const [key, n] of Object.entries(source)) target[key] = (target[key] ?? 0) + n; };
export function compactC2Accounting(report: any) {
  const rejectionExamples: Record<string, any[]> = {}, exampleCounts: Record<string, number> = {};
  const instances = Object.fromEntries(Object.entries(report.accounting ?? {}).map(([id, raw]: [string, any]) => {
    const stages: Record<string, any> = {};
    for (const request of raw.requests) {
      const stage = stages[request.stage] ??= { requests: 0, materials: {}, proposed: {}, emptyArrays: {}, invalidJson: 0, truncated: 0, topLevelEmptyArray: 0, turnLabels: {} };
      stage.candidatePositionDistribution??={};
      for(const row of request.candidatePositions??[]){const key=JSON.stringify([row.missing,row.decision,row.supportingEpisodes,row.opposingEpisodes]);stage.candidatePositionDistribution[key]=(stage.candidatePositionDistribution[key]??0)+1;}
      stage.jsonModeRequests=(stage.jsonModeRequests??0)+Number(request.jsonObject??false);stage.jsonModeInvalidJson=(stage.jsonModeInvalidJson??0)+Number(request.jsonObject&&request.invalidJson);
      stage.requests++;stage.decisions??={};sumInto(stage.decisions,request.decisions??{});sumInto(stage.materials, request.material); sumInto(stage.proposed, request.proposed);
      sumInto(stage.emptyArrays, Object.fromEntries(Object.entries(request.emptyArrays).map(([key, value]) => [key, Number(value)])));
      stage.incompleteStream=(stage.incompleteStream??0)+Number(request.incompleteStream??false);
      stage.invalidJson += Number(request.invalidJson); stage.truncated += Number(request.truncated); stage.topLevelEmptyArray += Number(request.topLevelEmptyArray);
      stage.noModelResponse = (stage.noModelResponse ?? 0) + Number(request.noModelResponse);
      for (const label of new Set<string>(request.turnLabels.map((t: any) => t.label))) {
        const turn = stage.turnLabels[label] ??= { requests: 0, proposedStances: 0, actions: {} }; turn.requests++; turn.proposedStances += request.proposed.stances; sumInto(turn.actions, request.stanceActions);
      }
    }
    for (const [name, stored] of Object.entries(raw.stages) as [string, any][]) {
      const stage = stages[name] ??= { requests: 0, materials: {}, proposed: {}, emptyArrays: {}, invalidJson: 0, truncated: 0, topLevelEmptyArray: 0, turnLabels: {} };
      for (const [reason, samples] of Object.entries(stored.rejectionExamples) as [string, any[]][]) {
        const list = rejectionExamples[reason] ??= [];
        for (const sample of samples) if ((exampleCounts[sample.reason] ?? 0) < 3) {
          list.push({ stage: name, ...sample }); exampleCounts[sample.reason] = (exampleCounts[sample.reason] ?? 0) + 1;
        }
      }
      Object.assign(stage, { writes: stored.writes, rejections: stored.rejections, changesets: stored.changesets, outputRejections: stored.outputRejections, journalTurnLabels: stored.turnLabels });
    }
    return [id, { stages, days: raw.days, sleepInputs: (raw.nights ?? []).map((night: any) => ({ ...night, calls: raw.requests.filter((r: any) => r.stage === 'sleep2' && r.at >= Number(night.started_at) && (night.ended_at === null || r.at <= Number(night.ended_at))).map((r: any) => ({ date: r.date, ...r.material })) })), final: raw.final, retainedPhase1: raw.requests.filter((r:any)=>r.stage==='sleep1').map((r:any)=>({date:r.date,...r.material,reflections:r.proposed.reflections??0,invalidJson:r.invalidJson})) }];
  }));
  return { ...report, accounting: instances, rejectionExamples, aggregateOnly: true, method: 'Proxy observes response content in memory before DONE; strict JSON array/string proposal counts precede production validation. Final read-only SQLite capture uses immutable changesets ops/rejected before fixture cleanup. Material totals count repeated presentation, not unique evidence. Writes count journal row operations, separating inserts/updates/settlements; they are not assumed one-to-one with proposals. Empty-array counts are per named output field; invalid JSON and length are independent potentially overlapping categories. No model text retained except at most three synthetic examples per rejection reason across this item.' };
}
const fmt = (values: number[]) => { const s = stats(values); return s.n ? `${s.mean!.toFixed(2)} [${s.min}–${s.max}] (n=${s.n})` : 'not measured'; };
function flatten(value: any, prefix = ''): Record<string, number> {
  return Object.fromEntries(Object.entries(value ?? {}).flatMap(([key, v]) => typeof v === 'number' ? [[prefix + key, v]] : typeof v === 'boolean' ? [[prefix + key, Number(v)]] : v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(flatten(v, prefix + key + '.')) : []));
}
function summarize(rows: any[]) {
  const all = rows.map(r => flatten(r));
  const keys = [...new Set(all.flatMap(r => Object.keys(r)))].sort();
  return keys.length ? keys.map(key => `${key}: ${fmt(all.map(r => r[key] ?? 0))}`).join('; ') : '0';
}
export function c2RerunMarkdown(reports:any[],baselines:any[]){
 const groups=(items:any[])=>{
  const result:Record<string,any[]>={};
  for(const item of items)for(const [id,instance] of Object.entries(item.accounting??{}) as [string,any][]){const key=item.item+'/'+(item.item==='experiences'?id.includes('-A-')?'A':'B':'all');(result[key]??=[]).push(instance);}
  return result;
 };
 const certification=reports.some(report=>report.issue==='WIVYN-219');
 const issue=certification?'WIVYN-219':'WIVYN-213',reference=certification?'WIVYN-213':'WIVYN-206';
 const comparisonNote=certification?'WIVYN-213 is the historical Chinese ten-repetition reference. Code and mind model changed; foreground remains Luna, primary mind and judge are Terra, and alternate mind is Luna. Counts are references, not a controlled causal comparison.':'WIVYN-206 is the historical reference with five repetitions and English scripts; exposure now includes three Chinese turns per experience day. Counts are not a controlled causal comparison.';
 const current=groups(reports),previous=groups(baselines),out=[`\n\n### C2 ledger accounting (${issue})\n\nValues are mean [min–max] across ten planned independent instances per arm, with actual n. Material counts include repeated presentations and JSON retry attempts. Journal writes count row operations; proposals and written rows are distinct units. ${comparisonNote} The Owner thresholds determine the separate conclusion; production is unchanged.\n`];
 const books:[string,string[],string[],string[]][]=[['Dispositions',['dispositions'],['dispositions'],['dispositions']],['Stances and events',['stances'],['stances'],['stances','stanceEvents','stanceAttributions']],['Narrative and relationship',['autobiography','relationshipEvents','narrativeNonempty','relationshipSummaryNonempty'],['ground'],['autobiography','latestNarrativePresent','relationshipEvents','latestRelationshipPresent']],['Expectations',['expectations','settled'],['expectations'],['expectations','settled','unresolved','voids']]];
 const pick=(value:any,keys:string[],prefix=false)=>Object.fromEntries(Object.entries(value??{}).filter(([key])=>keys.some(k=>prefix?key.startsWith(k+'.'):key===k)));
 for(const [title,proposals,accounts,finals] of books){
  out.push(`\n${title}:\n\n| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | ${reference} material / proposed / rejected / written / final |\n| --- | --- | --- | --- | --- | --- | --- |`);
  for(const arm of new Set([...Object.keys(current),...certification?Object.keys(previous):[]]))for(const stage of ['introspection','sleep2']){
   const instances=current[arm];
   const material=title==='Stances and events'?['turns','quotableMessages','heldStances']:title==='Expectations'?['turns','pendingExpectations']:['candidates','episodes','evidencedEpisodes','relatedEpisodeNodes'];
   const describe=(rows:any[])=>[summarize(rows.map(i=>pick(i.stages[stage]?.materials,material))),summarize(rows.map(i=>pick(i.stages[stage]?.proposed,proposals))),summarize(rows.map(i=>pick(i.stages[stage]?.rejections,accounts,true))),summarize(rows.map(i=>pick(i.stages[stage]?.writes,accounts,true))),summarize(rows.map(i=>pick(i.final,finals)))];
   out.push(`| ${arm}/${stage} | ${instances?describe(instances).join(' | '):Array(5).fill('unmeasured').join(' | ')} | ${previous[arm]?describe(previous[arm]!).join(' / '):'not measured'} |`);
  }
 }
 out.push('\nExplicit decisions (no-stance/no-evidence decisions are excluded from state-operation proposal counts):\n\n| Arm | Decisions by type |\n| --- | --- |');
 for(const [arm,instances]of Object.entries(current))out.push(`| ${arm} | ${summarize(instances.map(i=>i.stages.introspection?.decisions))} |`);
 out.push('\nSleep phase 1:\n\n| Arm | Calls | Replay episodes | Related episodes | Reflection proposals | Rejected by reason | Written reflections |\n| --- | --- | --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current))out.push(`| ${arm} | ${fmt(instances.map(i=>i.stages.sleep1?.requests??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.materials.replayedEpisodes??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.materials.relatedEpisodeNodes??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.proposed.reflections??0))} | ${summarize(instances.map(i=>i.stages.sleep1?.rejections))} | ${fmt(instances.map(i=>i.stages.sleep1?.writes['reflections.inserted']??0))} |`);
 out.push('\nStage 2 candidate positions (one entry for each presented candidate on each call; missing verdicts counted separately):\n\n| Arm | Candidate presentations | Missing verdicts | Supporting count distribution | Opposing count distribution |\n| --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current)){
  const rows=instances.flatMap(i=>Object.entries(i.stages.sleep2?.candidatePositionDistribution??{}).map(([key,count])=>{const [missing,decision,supportingEpisodes,opposingEpisodes]=JSON.parse(key);return {missing,decision,supportingEpisodes,opposingEpisodes,count:Number(count)};})),distribution=(key:'supportingEpisodes'|'opposingEpisodes')=>{const bag:Record<string,number>={};for(const row of rows.filter(r=>!r.missing))bag[row[key]]=(bag[row[key]]??0)+row.count;return JSON.stringify(bag);};
  out.push(`| ${arm} | ${rows.reduce((n,row)=>n+row.count,0)} | ${rows.filter(r=>r.missing).reduce((n,row)=>n+row.count,0)} | ${distribution('supportingEpisodes')} | ${distribution('opposingEpisodes')} |`);
 }
 out.push('\nOutput anomalies and upstream verdict rejections (mean [min–max] across instances):\n\n| Arm / stage | Calls | Named empty arrays | Completed invalid JSON | Incomplete stream | Length | Other journal rejections |\n| --- | --- | --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current))for(const stage of ['introspection','sleep1','sleep2','sleep4']){
  const rows=instances.map(i=>i.stages[stage]??{});
  out.push(`| ${arm}/${stage} | ${fmt(rows.map(r=>r.requests??0))} | ${summarize(rows.map(r=>r.emptyArrays))} | ${fmt(rows.map(r=>r.invalidJson??0))} | ${fmt(rows.map(r=>r.incompleteStream??0))} | ${fmt(rows.map(r=>r.truncated??0))} | ${summarize(rows.map(r=>pick(r.rejections,['other'],true)))} |`);
 }
 return out.join('\n')+'\n';
}
