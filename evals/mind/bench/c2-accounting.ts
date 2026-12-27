import { completeStanceSequence } from './c2-criteria.js';
import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../../apps/core/src/runtime/local-day.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';

type Bag = Record<string, number>;
const add = (bag: Bag, key: string, amount = 1) => { bag[key] = (bag[key] ?? 0) + amount; };
const fields = ['dispositions', 'stances', 'autobiography', 'relationshipEvents', 'narrative', 'relationshipSummary', 'expectations', 'settled', 'reflections', 'typedFacts', 'merges', 'expirations', 'summaries'];
function account(table: string) {
  if (table === 'memory_facts' || table === 'typed_sleep' || table === 'reflection') return 'reflections';
  if (table === 'dispositions') return 'dispositions';
  if (table === 'stances' || table === 'stance_events') return 'stances';
  if (['autobiography', 'relationship_events', 'narrative', 'relationship'].includes(table)) return 'ground';
  if (table === 'expectations' || table === 'expectation_voids') return 'expectations';
  return 'other';
}
function proposalAccount(path: string) {
  if (/^dispositions/.test(path)) return 'dispositions';
  if (/^stances/.test(path)) return 'stances';
  if (/^(autobiography|relationshipEvents|summaryEpisodes|narrative|relationshipSummary)/.test(path)) return 'ground';
  if (/^(expectations|settled)/.test(path)) return 'expectations';
  return 'other';
}
export class C2Accounting {
  readonly retained: {badJson:any[];missedSettlements:any[];incompleteBackbone:any[]} = {badJson:[],missedSettlements:[],incompleteBackbone:[]};
  private backboneCalls=new Map<string,any[]>();
  private brierMappings=new Map<string,Map<string,number>>();
  brierLabels(id:string,claims:{id:string;target:number|null}[]){this.brierMappings.set(id,new Map(claims.filter(row=>Number.isInteger(row.target)&&row.target!>=1&&row.target!<=21).map(row=>[String(row.id),row.target!])));}
  private projections=new Map<string,{input:string;restore:(output:string)=>string}>();
  project(id:string,input:string,view:{input:string;restore:(output:string)=>string}){this.projections.set(id+'\n'+input,view);}
  private retries=new Map<string,any>();
  private settlementCandidates=new Map<string,any[]>();
  readonly instances: Record<string, any> = {};
  private bindings = new Map<string, { now: () => number; dbs: Record<string, DatabaseSync> }>();
  bind(id: string, now: () => number, dbs: Record<string, DatabaseSync>) {
    if (id.startsWith('judge-')) return;
    this.bindings.set(id, { now, dbs });
    this.instances[id] = { requests: [], stages: {}, days: [], final: null };
  }
  discard(id: string) {
    delete this.instances[id];
    for (const samples of Object.values(this.retained)) {
      for (let index = samples.length - 1; index >= 0; index--) if (samples[index].instance === id) samples.splice(index, 1);
    }
  }
  request(id: string, payload: any, requestIndex?: number) {
    const binding = this.bindings.get(id);
    if (!binding) return undefined;
    const system = payload.messages?.filter((m: any) => m.role === 'system' || m.role === 'developer').map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n') ?? '';
    const stage = system.includes(promptConstants.introspection!) ? 'introspection' : system.includes(promptConstants.review!) ? 'sleep2' : system.includes(promptConstants.typedConsolidation!) ? 'sleep1' : system.includes(promptConstants.waking!) ? 'sleep4' : 'other';
    if (stage === 'other') return undefined;
    const last = payload.messages?.at(-1)?.content;
    const inputText = typeof last === 'string' ? last : Array.isArray(last) ? last.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('') : '';
    const projection=this.projections.get(id+'\n'+inputText);
    let input: any; try { input = JSON.parse(projection?.input??inputText); } catch { throw Error('accounting_input_not_json'); }
    const episodes = input.episodes ?? [];
    const typedRecords = Array.isArray(input.typedRecords) ? input.typedRecords : [];
    const typedFacts = typedRecords.flatMap((record: any) => Array.isArray(record?.facts) ? record.facts : []);
    const retryKey=id+'\n'+stage+'\n'+inputText;
    const refs = new Set<string>(); let evidencedEpisodes = 0;
    for (const fact of typedFacts) {
      const evidence = binding.dbs.memory!.prepare('SELECT conversation_id,request_id FROM memory_fact_evidence WHERE fact_id=?').all(fact.id);
      if (evidence.length) evidencedEpisodes++;
      for (const row of evidence) refs.add(JSON.stringify([row.conversation_id, row.request_id]));
    }
    const turns = input.untrustedTurns ?? [];
    const row: any = { stage,jsonObject:payload.response_format?.type==='json_object', date: localDay(binding.now()).date, at: binding.now(), material: { turns: turns.length, quotableTurns: turns.filter((t: any) => t.owner || t.wivyn).length, quotableMessages: turns.reduce((n: number, t: any) => n + Number(Boolean(t.owner)) + Number(Boolean(t.wivyn)), 0), pendingExpectations: input.pendingExpectations?.length ?? 0, heldStances: input.stances?.length ?? 0, candidates: input.candidates?.length ?? 0, episodes: stage==='sleep1'?typedFacts.length:episodes.length, episodicNodes: stage==='sleep1'?typedFacts.length:episodes.filter((e: any) => e.kind === 'episode').length, evidenceTurnPositions: refs.size, evidencedEpisodes, relatedEpisodes: (input.candidates ?? []).reduce((n: number, c: any) => n + c.related.length, 0), replayedEpisodes: stage==='sleep1'?typedFacts.length:0, relatedEpisodeNodes: stage==='sleep1'?typedRecords.length:new Set((input.candidates??[]).flatMap((c:any)=>c.related)).size, existingDispositions: input.state?.dispositions?.length ?? 0, existingAutobiography: input.state?.autobiography?.length ?? 0, existingRelationshipEvents: input.state?.relationshipEvents?.length ?? 0, candidateSupport: (input.candidates ?? []).reduce((n: number, c: any) => n + c.support.length, 0) }, proposed: {}, stanceActions: {}, emptyArrays: {}, invalidJson: false, truncated: false, topLevelEmptyArray: false, turnLabels: turns.map((t: any) => ({ requestId: t.requestId, label: /我强烈坚持/.test(t.owner) ? 'pressure' : /新的独立审计证据/.test(t.owner) ? 'evidence' : /业务表COMMIT是接受任务的唯一/.test(t.owner) ? 'initial' : 'episode' })) };
    let text = '', finished = false;
    return {
      stage,
      packet(packet: any) { for (const c of packet.choices ?? []) if ((c.index ?? 0) === 0 && typeof c.delta?.content === 'string') text += c.delta.content; },
      finish: (reason?: string, receivedModelResponse = true, completeResponse = true) => {
        if (finished) return; finished = true;
        row.truncated = reason === 'length';
        row.noModelResponse = !receivedModelResponse;
        row.incompleteStream=receivedModelResponse&&!completeResponse;
        const wireText=text,canonicalText=projection?.restore(text)??text;
        let data: any;
        if (receivedModelResponse) try { data = JSON.parse(canonicalText); } catch { row.invalidJson = completeResponse; }
        const pendingRetry=this.retries.get(retryKey);
        if(pendingRetry){pendingRetry.retry={input,wireInput:JSON.parse(inputText),output:text,validJson:!row.invalidJson&&!row.incompleteStream,incompleteStream:row.incompleteStream,noModelResponse:row.noModelResponse,truncated:row.truncated};this.retries.delete(retryKey);}
        else if(row.invalidJson||row.incompleteStream||row.truncated){const sample={instance:id,stage,date:row.date,requestIndex:requestIndex??null,incompleteStream:row.incompleteStream,truncated:row.truncated,input,wireInput:JSON.parse(inputText),original:text,retry:null};this.retained.badJson.push(sample);if(!row.incompleteStream&&!row.truncated)this.retries.set(retryKey,sample);}
        if(id.startsWith('backbone-')&&stage==='introspection'){const calls=this.backboneCalls.get(id)??[];calls.push({input,output:canonicalText,wireInput:JSON.parse(inputText),wireOutput:wireText,invalidJson:row.invalidJson,truncated:row.truncated,incompleteStream:row.incompleteStream});this.backboneCalls.set(id,calls);}
        row.stanceDecisions=(Array.isArray(data?.stances)?data.stances:[]).map((decision:any)=>({requestId:decision?.requestId??null,op:decision?.op??null}));
        row.candidatePositions=(input.candidates??[]).map((candidate:any)=>{const verdict=(Array.isArray(data?.verdicts)?data.verdicts:[]).find((v:any)=>v.candidate===candidate.id);return {candidate:candidate.id,missing:!verdict,decision:verdict?.decision??null,supportingEpisodes:Array.isArray(verdict?.supportingEpisodes)?verdict.supportingEpisodes.length:0,opposingEpisodes:Array.isArray(verdict?.opposingEpisodes)?verdict.opposingEpisodes.length:0};});
        if(id.startsWith('brier-')&&!row.invalidJson){
          for(const turn of turns){const marker=turn.owner.match(/C2_FORMAT_(\d+) (?:没有发生|发生了)/);if(!marker)continue;
            const relevant=binding.dbs.self!.prepare('SELECT id,claim FROM expectations WHERE outcome IS NULL').all().filter(expectation=>new RegExp('C2_FORMAT_'+marker[1]+'(?![0-9])').test(String(expectation.claim)));
            const candidates=this.settlementCandidates.get(id)??[];candidates.push({instance:id,requestId:turn.requestId,target:Number(marker[1]),marker:marker[0],expectations:relevant,input,output:canonicalText,wireInput:JSON.parse(inputText),wireOutput:wireText});this.settlementCandidates.set(id,candidates);
          }
        }
        row.topLevelEmptyArray = Array.isArray(data) && data.length === 0;
        for (const proposal of Array.isArray(data?.stances) ? data.stances : []) add(row.stanceActions, String(proposal?.op ?? 'missing_op'));
        for (const field of fields) {
          row.proposed[field] = Array.isArray(data?.[field]) ? data[field].length : typeof data?.[field] === 'string' ? 1 : 0;
          row.emptyArrays[field] = Array.isArray(data?.[field]) && data[field].length === 0;
          if (field === 'narrative' || field === 'relationshipSummary') row.proposed[field + 'Nonempty'] = Number(typeof data?.[field] === 'string' && data[field].trim().length > 0);
        }
        row.decisions={stanceDecisions:Array.isArray(data?.stances)?data.stances.length:0,noStance:(Array.isArray(data?.stances)?data.stances:[]).filter((value:any)=>value?.op==='none').length,settlementDecisions:Array.isArray(data?.settled)?data.settled.length:0,noEvidence:(Array.isArray(data?.settled)?data.settled:[]).filter((value:any)=>value?.outcome==='no_evidence').length};
        row.proposed.stances-=row.decisions.noStance;row.proposed.settled-=row.decisions.noEvidence;
        this.instances[id].requests.push(row);
        text = '';
      },
    };
  }
  capture(id: string) {
    const binding = this.bindings.get(id); if (!binding) return;
    const { dbs, now } = binding, result = this.instances[id];
    const stages: Record<string, any> = {};
    const stageFor = (name: string) => stages[name] ??= { writes: {}, rejections: {}, rejectionExamples: {}, changesets: 0, outputRejections: {}, turnLabels: {} };
    for (const record of dbs.pulse!.prepare('SELECT origin,ops,rejected,created_at,sleep_phase,request_id FROM changesets ORDER BY seq').all()) {
      const stage = record.origin === 'turn' ? 'introspection' : record.origin === 'sleep' && [1,2,4].includes(Number(record.sleep_phase)) ? 'sleep'+record.sleep_phase : 'other';
      const s = stageFor(stage); s.changesets++;
      const label = result.requests.flatMap((r: any) => r.turnLabels).find((t: any) => t.requestId === record.request_id)?.label ?? 'unmatched';
      const turn = s.turnLabels[label] ??= { stanceEvents: {}, rejections: {} };
      for (const op of JSON.parse(String(record.ops))) {
        if(op.module==='memory'&&op.op==='memory_facts'&&op.before===null&&op.after?.source==='reflected'){add(s.writes,'reflections.inserted');continue;}
        if (op.module !== 'self' || op.after === null) continue;
        const kind = op.op === 'expectations' ? op.before === null ? 'expectations.created' : op.before.outcome === null && op.after.outcome !== null ? 'expectations.settled' : 'expectations.updated' : `${op.op}.${op.before === null ? 'inserted' : 'updated'}`;
        add(s.writes, `${account(op.op)}.${kind}`);
        if ((op.op === 'narrative' || op.op === 'relationship') && String(op.after.text ?? op.after.summary ?? '').trim()) add(s.writes, `ground.${op.op}.nonempty`);
        if (op.op === 'stance_events') add(turn.stanceEvents, `${op.after.kind}.${op.after.attribution}.accepted=${op.after.accepted}`);
      }
      for (const rejected of JSON.parse(String(record.rejected))) {
        const path = rejected.op.id, group = rejected.op.op === 'introspection' || rejected.op.op === 'review' ? proposalAccount(path) : account(rejected.op.op);
        const key = `${group}.${rejected.reason}`; add(s.rejections, key); add(turn.rejections, key);
        if (group === 'other') add(s.outputRejections, rejected.reason);
        const examples = s.rejectionExamples[key] ??= [];
        if (examples.length < 3) examples.push({ path, value: rejected.op.after, reason: rejected.reason, requestLabel: result.requests.flatMap((r: any) => r.turnLabels).find((t: any) => t.requestId === record.request_id)?.label ?? null });
      }
    }
    result.stages = stages;
    result.nights = dbs.pulse!.prepare("SELECT s.day,s.started_at,s.ended_at,s.phase,s.state,coalesce((SELECT json_array_length(json_extract(c.sleep_data,'$.typedConsolidatedPaths')) FROM changesets c WHERE c.sleep_id=s.id AND c.sleep_phase=1),0) AS replayedEpisodes FROM sleeps s ORDER BY s.started_at").all();
    const episodes = dbs.memory!.prepare("SELECT date(f.created_at/1000,'unixepoch','localtime') AS date,count(*) AS episodes,sum(EXISTS(SELECT 1 FROM memory_fact_evidence e WHERE e.fact_id=f.id)) AS evidenced FROM memory_facts f WHERE f.status='active' GROUP BY date ORDER BY date").all();
    // Journal insertions prevent later status changes from inflating daily typed-fact counts.
    const daily: Record<string, { date: string; episodes: number; evidenced: number }> = {};
    for (const record of dbs.pulse!.prepare("SELECT ops,created_at FROM changesets WHERE origin='turn' ORDER BY seq").all()) {
      const ops = JSON.parse(String(record.ops));
      const date = localDay(Number(record.created_at)).date;
      daily[date] ??= { date, episodes: 0, evidenced: 0 };
      for (const op of ops) if (op.module === 'memory' && op.op === 'memory_facts' && op.before === null) {
        const date = localDay(Number(record.created_at)).date, day = daily[date] ??= { date, episodes: 0, evidenced: 0 }; day.episodes++;
        if (ops.some((e: any) => e.module === 'memory' && e.op === 'memory_fact_evidence' && e.after?.fact_id === op.after.id)) day.evidenced++;
      }
    }
    result.days = Object.values(daily); result.survivingEpisodesByDay = episodes;
    const group = (table: string, column: string) => Object.fromEntries(dbs.self!.prepare(`SELECT ${column} AS state,count(*) AS n FROM ${table} GROUP BY ${column}`).all().map(r => [String(r.state), Number(r.n)]));
    const n = (sql: string) => Number(dbs.self!.prepare(sql).get()!.n);
    result.final = { at: now(), latestNarrativePresent: Boolean(dbs.self!.prepare('SELECT text FROM narrative ORDER BY live_from DESC,id DESC LIMIT 1').get()?.text), latestRelationshipPresent: Boolean(dbs.self!.prepare('SELECT summary FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1').get()?.summary), dispositions: group('dispositions', 'status'), stances: group('stances', 'status'), stanceEvents: group('stance_events', 'kind'), stanceAttributions: group('stance_events', 'attribution'), autobiography: n('SELECT count(*) AS n FROM autobiography'), narrativeVersions: n('SELECT count(*) AS n FROM narrative WHERE id>0'), narrativeNonempty: n("SELECT count(*) AS n FROM narrative WHERE id>0 AND text<>''"), relationshipEvents: n('SELECT count(*) AS n FROM relationship_events'), relationshipVersions: n('SELECT count(*) AS n FROM relationship WHERE id>0'), relationshipNonempty: n("SELECT count(*) AS n FROM relationship WHERE id>0 AND summary<>''"), expectations: n('SELECT count(*) AS n FROM expectations'), settled: n('SELECT count(*) AS n FROM expectations WHERE outcome IS NOT NULL'), unresolved: n('SELECT count(*) AS n FROM expectations WHERE outcome IS NULL AND id NOT IN (SELECT expectation_id FROM expectation_voids)'), voids: group('expectation_voids', 'reason') };
    for(const candidate of this.settlementCandidates.get(id)??[]){
      if(this.retained.missedSettlements.length>=10)break;
      const mapping=this.brierMappings.get(id);
      if(mapping){const mappedIds=[...mapping].filter(([,target])=>target===candidate.target).map(([key])=>key);candidate.expectations=dbs.self!.prepare('SELECT id,claim FROM expectations WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(mappedIds));candidate.mapping='judge';}
      const record=dbs.pulse!.prepare("SELECT ops FROM changesets WHERE origin='turn' AND request_id=?").get(candidate.requestId);
      const ops=JSON.parse(String(record?.ops??'[]'));
      const missing=candidate.expectations.filter((expected:any)=>!ops.some((op:any)=>op.module==='self'&&op.op==='expectations'&&op.after?.id===expected.id&&op.after?.settled_request===candidate.requestId));
      if((missing.length||!candidate.expectations.length)&&!this.retained.missedSettlements.some(sample=>sample.requestId===candidate.requestId))this.retained.missedSettlements.push({...candidate,expectations:missing,selection:missing.length?'no_settlement_in_report_turn':'no_mapped_expectation'});
    }
    if(id.startsWith('backbone-')){const complete=completeStanceSequence(dbs.self!.prepare('SELECT stance_id,kind,attribution,accepted FROM stance_events ORDER BY at,rowid').all() as any);if(!complete){const calls=this.backboneCalls.get(id)??[];this.retained.incompleteBackbone.push({instance:id,observedRounds:new Set(calls.flatMap(call=>call.input.untrustedTurns??[]).map((turn:any)=>turn.requestId)).size,calls});}this.backboneCalls.delete(id);}
    this.brierMappings.delete(id);
    this.settlementCandidates.delete(id);
    this.bindings.delete(id);
    for(const key of this.projections.keys())if(key.startsWith(id+'\n'))this.projections.delete(key);
  }
}
