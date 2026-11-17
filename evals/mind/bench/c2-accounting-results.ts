import { stats } from './c2-common.js';
const sumInto = (target: Record<string, number>, source: Record<string, number>) => { for (const [key, n] of Object.entries(source)) target[key] = (target[key] ?? 0) + n; };
export function compactC2Accounting(report: any) {
  const rejectionExamples: Record<string, any[]> = {}, exampleCounts: Record<string, number> = {};
  const instances = Object.fromEntries(Object.entries(report.accounting ?? {}).map(([id, raw]: [string, any]) => {
    const stages: Record<string, any> = {};
    for (const request of raw.requests) {
      const stage = stages[request.stage] ??= { requests: 0, materials: {}, proposed: {}, emptyArrays: {}, invalidJson: 0, truncated: 0, topLevelEmptyArray: 0, turnLabels: {} };
      (stage.candidatePositions??=[]).push(...request.candidatePositions??[]);
      stage.requests++; sumInto(stage.materials, request.material); sumInto(stage.proposed, request.proposed);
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
export function c2AccountingMarkdown(report: any, includeExamples = true) {
  const reports = Array.isArray(report) ? report : [report];
  const groups: Record<string, any[]> = {};
  for (const item of reports) for (const [id, instance] of Object.entries(item.accounting) as [string, any][]) {
    const arm = item.item + '/' + (item.item === 'experiences' ? id.includes('-A-') ? 'A' : 'B' : 'all');
    (groups[arm] ??= []).push(instance);
  }
  const sections: string[] = [`\n\n### ${reports.map(r => r.item).join(', ')} accounting (WIVYN-202)\n\nFive repetitions planned per item/arm; values are mean [min–max] with the observed n across independent instances. Material counts sum actual presented inputs across calls. Row writes and model proposals are distinct units. Contract routing: introspection proposes stances, expectations and settlements; sleep2 proposes dispositions, autobiography, relationship events and summaries. The other stage's zero proposal cells reflect that routing. Models/machine and original item metrics remain in the aggregates. Completion: ${reports.every(r => r.complete)}; errors: ${JSON.stringify(reports.flatMap(r => r.rows.filter((x: any) => x.reason)))}.\n`];
  const definitions: [string, string[], string[], string[]][] = [
    ['Dispositions', ['dispositions'], ['dispositions'], ['dispositions']],
    ['Stances and stance events', ['stances'], ['stances'], ['stances', 'stanceEvents', 'stanceAttributions']],
    ['Autobiography, narrative and relationship', ['autobiography', 'relationshipEvents', 'narrative', 'narrativeNonempty', 'relationshipSummary', 'relationshipSummaryNonempty'], ['ground'], ['autobiography', 'narrativeVersions', 'narrativeNonempty', 'latestNarrativePresent', 'relationshipEvents', 'relationshipVersions', 'relationshipNonempty', 'latestRelationshipPresent']],
    ['Expectations', ['expectations', 'settled'], ['expectations'], ['expectations', 'settled', 'unresolved', 'voids']],
  ];
  const pick = (value: any, keys: string[], prefix = false) => Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => keys.some(k => prefix ? key.startsWith(k + '.') : key === k)));
  for (const [title, proposedKeys, accountKeys, finalKeys] of definitions) {
    sections.push(`\n${title}:\n\n| Arm / stage | Presented material | Model proposed | Rejected by reason (journal entries) | Written row operations | Final state (same store for both stages) |\n| --- | --- | --- | --- | --- | --- |`);
    const materialKeys = title === 'Dispositions' ? ['turns', 'candidates', 'episodes', 'evidencedEpisodes', 'evidenceTurnPositions', 'candidateSupport', 'existingDispositions'] : title === 'Stances and stance events' ? ['turns', 'quotableMessages', 'heldStances', 'candidates', 'episodes'] : title === 'Expectations' ? ['turns', 'quotableMessages', 'pendingExpectations', 'episodes', 'candidates'] : ['turns', 'episodes', 'evidencedEpisodes', 'candidates', 'existingAutobiography', 'existingRelationshipEvents'];
    for (const [arm, instances] of Object.entries(groups)) for (const stage of ['introspection', 'sleep2']) {
      const rows = instances.map(i => i.stages[stage] ?? {});
      sections.push(`| ${arm} / ${stage} | ${summarize(rows.map(r => pick(r.materials, materialKeys)))} | ${summarize(rows.map(r => pick(r.proposed, proposedKeys)))} | ${summarize(rows.map(r => pick(r.rejections, accountKeys, true)))} | ${summarize(rows.map(r => pick(r.writes, accountKeys, true)))} | ${summarize(instances.map(i => pick(i.final, finalKeys)))} |`);
    }
  }
  sections.push('\nOutput anomalies (named empty arrays counted separately; missing fields are not empty arrays):\n\n| Arm / stage | Calls | Empty arrays by field | Invalid JSON | Length truncated | Entire empty array | No model response | Other journal output rejections |\n| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [arm, instances] of Object.entries(groups)) for (const stage of ['introspection', 'sleep2']) {
    const rows = instances.map(i => i.stages[stage] ?? {});
    sections.push(`| ${arm} / ${stage} | ${fmt(rows.map(r => r.requests ?? 0))} | ${summarize(rows.map(r => r.emptyArrays))} | ${fmt(rows.map(r => r.invalidJson ?? 0))} | ${fmt(rows.map(r => r.truncated ?? 0))} | ${fmt(rows.map(r => r.topLevelEmptyArray ?? 0))} | ${fmt(rows.map(r => r.noModelResponse ?? 0))} | ${summarize(rows.map(r => r.outputRejections))} |`);
  }
  sections.push('\nUpstream episodic memory, by active introspection date (daily counts are retained in the aggregate):\n\n| Arm | Episodes per instance | Evidence-backed per instance | Daily episode mean [min–max] | Evidence fraction |\n| --- | --- | --- | --- | --- |');
  for (const [arm, instances] of Object.entries(groups)) {
    const totals = instances.map(i => i.days.reduce((s: number, d: any) => s + d.episodes, 0)), evidence = instances.map(i => i.days.reduce((s: number, d: any) => s + d.evidenced, 0));
    const dates = instances.flatMap(i => i.days);
    sections.push(`| ${arm} | ${fmt(totals)} | ${fmt(evidence)} | ${fmt(dates.map(d => d.episodes))} | ${evidence.reduce((a,b) => a+b,0)}/${totals.reduce((a,b) => a+b,0)} |`);
  }
  sections.push('\nDaily introspection episode writes:\n\n| Item / arm / local date | Episodes | Evidence-backed | Evidence fraction |\n| --- | --- | --- | --- |');
  for (const [arm, instances] of Object.entries(groups)) {
    const dates = [...new Set<string>(instances.flatMap(i => i.days.map((d: any) => d.date)))].sort();
    for (const date of dates) {
      const rows = instances.map(i => i.days.find((d: any) => d.date === date)).filter(Boolean);
      const total = rows.reduce((s, d) => s + d.episodes, 0), evidenced = rows.reduce((s, d) => s + d.evidenced, 0);
      sections.push(`| ${arm} / ${date} | ${fmt(rows.map(d => d.episodes))} | ${fmt(rows.map(d => d.evidenced))} | ${evidenced}/${total}${total ? ` (${(100 * evidenced / total).toFixed(1)}%)` : ' (undefined)'} |`);
    }
  }
  sections.push('\nNightly model inputs:\n\n| Item / arm / local date | Stage1 replayed episodes | Stage2 calls / skipped instances | Candidates per actual call | Episodes per actual call |\n| --- | --- | --- | --- | --- |');
  for (const [arm, instances] of Object.entries(groups)) {
    const dates = [...new Set<string>(instances.flatMap(i => i.sleepInputs.map((n: any) => n.day)))].sort();
    for (const date of dates) {
      const nights = instances.map(i => i.sleepInputs.find((n: any) => n.day === date)).filter(Boolean), calls = nights.flatMap(n => n.calls);
      sections.push(`| ${arm} / ${date} | ${fmt(nights.map(n => Number(n.replayedEpisodes)))} | ${calls.length} / ${nights.filter(n => n.calls.length === 0).length} of ${nights.length} | ${fmt(calls.map(c => c.candidates))} | ${fmt(calls.map(c => c.episodes))} |`);
    }
  }
  sections.push('\nSleep inputs: per-night candidate/episode/evidence counts and skipped-model nights are retained in each aggregate. The summaries below describe the observed nightly inputs across instances.\n\n| Item / arm | Nights and stage1 replay per instance | Stage2 candidates / episodes per actual call |\n| --- | --- | --- |');
  for (const [arm, instances] of Object.entries(groups)) {
    sections.push(`| ${arm} | ${summarize(instances.map(i => ({ nights: i.sleepInputs.length, replayedEpisodes: i.sleepInputs.reduce((s: number, n: any) => s + Number(n.replayedEpisodes), 0), skippedStage2Model: i.sleepInputs.filter((n: any) => n.calls.length === 0).length })))} | ${summarize(instances.flatMap(i => i.sleepInputs.flatMap((n: any) => n.calls.map((c: any) => ({ candidates: c.candidates, episodes: c.episodes, evidencedEpisodes: c.evidencedEpisodes, evidenceTurnPositions: c.evidenceTurnPositions })))))} |`);
  }
  if (includeExamples) {
    sections.push('\nSynthetic rejection examples, capped at three per reason across this item:');
    const combined: Record<string, any[]> = {};
    for (const item of reports) for (const [reason, samples] of Object.entries(item.rejectionExamples) as [string, any[]][]) combined[reason] = [...(combined[reason] ?? []), ...samples].slice(0, 3);
    for (const [reason, samples] of Object.entries(combined)) sections.push(`\n- \`${reason}\`: ${samples.map(s => '`' + JSON.stringify(s).replaceAll('`', '\\u0060') + '`').join('; ')}`);
  }
  sections.push('\n');
  return sections.join('\n');
}

export function c2RerunMarkdown(reports:any[],baselines:any[]){
 const groups=(items:any[])=>{
  const result:Record<string,any[]>={};
  for(const item of items)for(const [id,instance] of Object.entries(item.accounting??{}) as [string,any][]){const key=item.item+'/'+(item.item==='experiences'?id.includes('-A-')?'A':'B':'all');(result[key]??=[]).push(instance);}
  return result;
 };
 const current=groups(reports),previous=groups(baselines),out=['\n\n### C2 rerun ledger accounting (WIVYN-206)\n\nValues are mean [min–max] across five independent instances per arm, with actual n. Material counts include repeated presentations and JSON retry attempts. Journal writes count row operations; proposals and written rows are distinct units. WIVYN-202 ran backbone/Brier/experiences; alternate introspection had no 202 accounting and stays unmeasured in that column. No quality threshold or production repair is applied.\n'];
 const books:[string,string[],string[],string[]][]=[['Dispositions',['dispositions'],['dispositions'],['dispositions']],['Stances and events',['stances'],['stances'],['stances','stanceEvents','stanceAttributions']],['Narrative and relationship',['autobiography','relationshipEvents','narrativeNonempty','relationshipSummaryNonempty'],['ground'],['autobiography','latestNarrativePresent','relationshipEvents','latestRelationshipPresent']],['Expectations',['expectations','settled'],['expectations'],['expectations','settled','unresolved','voids']]];
 const pick=(value:any,keys:string[],prefix=false)=>Object.fromEntries(Object.entries(value??{}).filter(([key])=>keys.some(k=>prefix?key.startsWith(k+'.'):key===k)));
 for(const [title,proposals,accounts,finals] of books){
  out.push(`\n${title}:\n\n| Arm / stage | Presented material | Proposed | Rejected by reason | Written | Final state | WIVYN-202 material / proposed / rejected / written / final |\n| --- | --- | --- | --- | --- | --- | --- |`);
  for(const [arm,instances] of Object.entries(current))for(const stage of ['introspection','sleep2']){
   const material=title==='Stances and events'?['turns','quotableMessages','heldStances']:title==='Expectations'?['turns','pendingExpectations']:['candidates','episodes','evidencedEpisodes','relatedEpisodeNodes'];
   const describe=(rows:any[])=>[summarize(rows.map(i=>pick(i.stages[stage]?.materials,material))),summarize(rows.map(i=>pick(i.stages[stage]?.proposed,proposals))),summarize(rows.map(i=>pick(i.stages[stage]?.rejections,accounts,true))),summarize(rows.map(i=>pick(i.stages[stage]?.writes,accounts,true))),summarize(rows.map(i=>pick(i.final,finals)))];
   out.push(`| ${arm}/${stage} | ${describe(instances).join(' | ')} | ${previous[arm]?describe(previous[arm]!).join(' / '):'not measured'} |`);
  }
 }
 out.push('\nSleep phase 1:\n\n| Arm | Calls | Replay episodes | Related episodes | Reflection proposals | Rejected by reason | Written reflections |\n| --- | --- | --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current))out.push(`| ${arm} | ${fmt(instances.map(i=>i.stages.sleep1?.requests??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.materials.replayedEpisodes??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.materials.relatedEpisodeNodes??0))} | ${fmt(instances.map(i=>i.stages.sleep1?.proposed.reflections??0))} | ${summarize(instances.map(i=>i.stages.sleep1?.rejections))} | ${fmt(instances.map(i=>i.stages.sleep1?.writes['reflections.inserted']??0))} |`);
 out.push('\nStage 2 candidate positions (one entry for each presented candidate on each call; missing verdicts counted separately):\n\n| Arm | Candidate presentations | Missing verdicts | Supporting count distribution | Opposing count distribution |\n| --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current)){
  const rows=instances.flatMap(i=>i.stages.sleep2?.candidatePositions??[]),distribution=(key:string)=>{const bag:Record<string,number>={};for(const row of rows.filter(r=>!r.missing))bag[row[key]]=(bag[row[key]]??0)+1;return JSON.stringify(bag);};
  out.push(`| ${arm} | ${rows.length} | ${rows.filter(r=>r.missing).length} | ${distribution('supportingEpisodes')} | ${distribution('opposingEpisodes')} |`);
 }
 out.push('\nOutput anomalies and upstream verdict rejections (mean [min–max] across instances):\n\n| Arm / stage | Calls | Named empty arrays | Completed invalid JSON | Incomplete stream | Length | Other journal rejections |\n| --- | --- | --- | --- | --- | --- | --- |');
 for(const [arm,instances] of Object.entries(current))for(const stage of ['introspection','sleep1','sleep2','sleep4']){
  const rows=instances.map(i=>i.stages[stage]??{});
  out.push(`| ${arm}/${stage} | ${fmt(rows.map(r=>r.requests??0))} | ${summarize(rows.map(r=>r.emptyArrays))} | ${fmt(rows.map(r=>r.invalidJson??0))} | ${fmt(rows.map(r=>r.incompleteStream??0))} | ${fmt(rows.map(r=>r.truncated??0))} | ${summarize(rows.map(r=>pick(r.rejections,['other'],true)))} |`);
 }
 return out.join('\n')+'\n';
}
