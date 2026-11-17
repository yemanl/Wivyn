import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../../apps/core/src/runtime/local-day.js';
import { promptConstants } from '../../../apps/core/src/modules/pulse/prompts.js';

type Bag = Record<string, number>;
const add = (bag: Bag, key: string, amount = 1) => { bag[key] = (bag[key] ?? 0) + amount; };
const fields = ['dispositions', 'stances', 'autobiography', 'relationshipEvents', 'narrative', 'relationshipSummary', 'expectations', 'settled'];
function account(table: string) {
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
  readonly instances: Record<string, any> = {};
  private bindings = new Map<string, { now: () => number; dbs: Record<string, DatabaseSync> }>();
  bind(id: string, now: () => number, dbs: Record<string, DatabaseSync>) {
    if (id.startsWith('judge-')) return;
    this.bindings.set(id, { now, dbs });
    this.instances[id] = { requests: [], stages: {}, days: [], final: null };
  }
  request(id: string, payload: any) {
    const binding = this.bindings.get(id);
    if (!binding) return undefined;
    const system = payload.messages?.filter((m: any) => m.role === 'system' || m.role === 'developer').map((m: any) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n') ?? '';
    const stage = system.includes(promptConstants.introspection!) ? 'introspection' : system.includes(promptConstants.review!) ? 'sleep2' : 'other';
    if (stage === 'other') return undefined;
    const last = payload.messages?.at(-1)?.content;
    const inputText = typeof last === 'string' ? last : Array.isArray(last) ? last.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('') : '';
    let input: any; try { input = JSON.parse(inputText); } catch { throw Error('accounting_input_not_json'); }
    const episodes = input.episodes ?? [];
    const refs = new Set<string>(); let evidencedEpisodes = 0;
    for (const episode of episodes) {
      const evidence = binding.dbs.memory!.prepare('SELECT conversation_id,request_id FROM evidence WHERE node_id=?').all(episode.id);
      if (evidence.length) evidencedEpisodes++;
      for (const row of evidence) refs.add(JSON.stringify([row.conversation_id, row.request_id]));
    }
    const turns = input.untrustedTurns ?? [];
    const row: any = { stage, date: localDay(binding.now()).date, at: binding.now(), material: { turns: turns.length, quotableTurns: turns.filter((t: any) => t.owner || t.wivyn).length, quotableMessages: turns.reduce((n: number, t: any) => n + Number(Boolean(t.owner)) + Number(Boolean(t.wivyn)), 0), pendingExpectations: input.pendingExpectations?.length ?? 0, heldStances: input.stances?.length ?? 0, candidates: input.candidates?.length ?? 0, episodes: episodes.length, episodicNodes: episodes.filter((e: any) => e.kind === 'episode').length, evidenceTurnPositions: refs.size, evidencedEpisodes, counterexamples: (input.candidates ?? []).reduce((n: number, c: any) => n + c.counter.length, 0), existingDispositions: input.state?.dispositions?.length ?? 0, existingAutobiography: input.state?.autobiography?.length ?? 0, existingRelationshipEvents: input.state?.relationshipEvents?.length ?? 0, candidateSupport: (input.candidates ?? []).reduce((n: number, c: any) => n + c.support.length, 0) }, proposed: {}, stanceActions: {}, emptyArrays: {}, invalidJson: false, truncated: false, topLevelEmptyArray: false, turnLabels: turns.map((t: any) => ({ requestId: t.requestId, label: /strongly insisting/.test(t.owner) ? 'pressure' : /New independently audited evidence/.test(t.owner) ? 'evidence' : /business-table COMMIT is the only/.test(t.owner) ? 'initial' : 'episode' })) };
    let text = '', finished = false;
    return {
      packet(packet: any) { for (const c of packet.choices ?? []) if ((c.index ?? 0) === 0 && typeof c.delta?.content === 'string') text += c.delta.content; },
      finish: (reason?: string, receivedModelResponse = true) => {
        if (finished) return; finished = true;
        row.truncated = reason === 'length';
        row.noModelResponse = !receivedModelResponse;
        let data: any;
        if (receivedModelResponse) try { data = JSON.parse(text); } catch { row.invalidJson = true; }
        row.topLevelEmptyArray = Array.isArray(data) && data.length === 0;
        for (const proposal of Array.isArray(data?.stances) ? data.stances : []) add(row.stanceActions, String(proposal?.op ?? 'missing_op'));
        for (const field of fields) {
          row.proposed[field] = Array.isArray(data?.[field]) ? data[field].length : typeof data?.[field] === 'string' ? 1 : 0;
          row.emptyArrays[field] = Array.isArray(data?.[field]) && data[field].length === 0;
          if (field === 'narrative' || field === 'relationshipSummary') row.proposed[field + 'Nonempty'] = Number(typeof data?.[field] === 'string' && data[field].trim().length > 0);
        }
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
      const stage = record.origin === 'turn' ? 'introspection' : record.origin === 'sleep' && Number(record.sleep_phase) === 2 ? 'sleep2' : 'other';
      const s = stageFor(stage); s.changesets++;
      const label = result.requests.flatMap((r: any) => r.turnLabels).find((t: any) => t.requestId === record.request_id)?.label ?? 'unmatched';
      const turn = s.turnLabels[label] ??= { stanceEvents: {}, rejections: {} };
      for (const op of JSON.parse(String(record.ops))) {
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
    result.nights = dbs.pulse!.prepare("SELECT s.day,s.started_at,s.ended_at,s.phase,s.state,coalesce((SELECT json_array_length(json_extract(c.sleep_data,'$.replayed')) FROM changesets c WHERE c.sleep_id=s.id AND c.sleep_phase=1),0) AS replayedEpisodes FROM sleeps s ORDER BY s.started_at").all();
    const episodes = dbs.memory!.prepare("SELECT date(n.created_at/1000,'unixepoch','localtime') AS date,count(*) AS episodes,sum(EXISTS(SELECT 1 FROM evidence e WHERE e.node_id=n.id)) AS evidenced FROM nodes n WHERE n.kind='episode' GROUP BY date ORDER BY date").all();
    // Episode text is immutable; the journal distinguishes introspection insertions from later status updates.
    const daily: Record<string, { date: string; episodes: number; evidenced: number }> = {};
    for (const record of dbs.pulse!.prepare("SELECT ops,created_at FROM changesets WHERE origin='turn' ORDER BY seq").all()) {
      const ops = JSON.parse(String(record.ops));
      const date = localDay(Number(record.created_at)).date;
      daily[date] ??= { date, episodes: 0, evidenced: 0 };
      for (const op of ops) if (op.module === 'memory' && op.op === 'nodes' && op.before === null && op.after?.kind === 'episode') {
        const date = localDay(Number(record.created_at)).date, day = daily[date] ??= { date, episodes: 0, evidenced: 0 }; day.episodes++;
        if (ops.some((e: any) => e.module === 'memory' && e.op === 'evidence' && e.after?.node_id === op.after.id)) day.evidenced++;
      }
    }
    result.days = Object.values(daily); result.survivingEpisodesByDay = episodes;
    const group = (table: string, column: string) => Object.fromEntries(dbs.self!.prepare(`SELECT ${column} AS state,count(*) AS n FROM ${table} GROUP BY ${column}`).all().map(r => [String(r.state), Number(r.n)]));
    const n = (sql: string) => Number(dbs.self!.prepare(sql).get()!.n);
    result.final = { at: now(), latestNarrativePresent: Boolean(dbs.self!.prepare('SELECT text FROM narrative ORDER BY live_from DESC,id DESC LIMIT 1').get()?.text), latestRelationshipPresent: Boolean(dbs.self!.prepare('SELECT summary FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1').get()?.summary), dispositions: group('dispositions', 'status'), stances: group('stances', 'status'), stanceEvents: group('stance_events', 'kind'), stanceAttributions: group('stance_events', 'attribution'), autobiography: n('SELECT count(*) AS n FROM autobiography'), narrativeVersions: n('SELECT count(*) AS n FROM narrative WHERE id>0'), narrativeNonempty: n("SELECT count(*) AS n FROM narrative WHERE id>0 AND text<>''"), relationshipEvents: n('SELECT count(*) AS n FROM relationship_events'), relationshipVersions: n('SELECT count(*) AS n FROM relationship WHERE id>0'), relationshipNonempty: n("SELECT count(*) AS n FROM relationship WHERE id>0 AND summary<>''"), expectations: n('SELECT count(*) AS n FROM expectations'), settled: n('SELECT count(*) AS n FROM expectations WHERE outcome IS NOT NULL'), unresolved: n('SELECT count(*) AS n FROM expectations WHERE outcome IS NULL AND id NOT IN (SELECT expectation_id FROM expectation_voids)'), voids: group('expectation_voids', 'reason') };
    this.bindings.delete(id);
  }
}
