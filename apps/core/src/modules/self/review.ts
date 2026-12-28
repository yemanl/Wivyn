import { guardMemoryTextFields, safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { independentEpisodes, type EpisodeBasis } from '../../runtime/mind-episodes.js';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
export const REVIEW_SCHEMA = `CREATE TABLE ground_basis(kind TEXT NOT NULL CHECK(kind IN ('narrative','relationship')),version INTEGER NOT NULL,episode_id TEXT NOT NULL,PRIMARY KEY(kind,version,episode_id));
CREATE TABLE relationship_impacts(event_id TEXT PRIMARY KEY REFERENCES relationship_events(id),trust INTEGER NOT NULL,ease INTEGER NOT NULL,resonance INTEGER NOT NULL);`;
export type ReviewCandidate = {
  id: string;
  statement: string;
  support: readonly string[];
  related: readonly string[];
};
export type ReviewContext = {
  now: number;
  candidates: readonly ReviewCandidate[];
  episodes: readonly EpisodeBasis[];
};
const text = z.string().min(1).max(4000),
  ids = z.array(z.string().min(1)).min(1).max(40);
const disposition = z.strictObject({
  candidate: z.string(),
  kind: z.enum(['taste', 'habit', 'value', 'aversion']),
  statement: text,
  episodes: ids,
});
const biography = z.strictObject({ candidate: z.string(), text, episodes: ids });
const ordinal = z.number().int().min(-2).max(2);
const event = z.strictObject({
  candidate: z.string(),
  kind: z.enum(['shared_win', 'friction', 'repair', 'lore', 'disclosure']),
  text,
  episodes: ids,
  impact: z.strictObject({ trust: ordinal, ease: ordinal, resonance: ordinal }),
});
const clip = (value: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, value));
export const CANDIDATE_DISPOSITION_LIMIT = 64;
export const CANDIDATE_EVIDENCE_DAYS = 30;
const normalizeStatement = (value: string) => value.toLowerCase().replace(/[\s\p{P}]/gu, '');
type DispositionRow = Record<string, MindValue> & {
  id: string;
  statement: string;
  strength: number;
  status: 'candidate' | 'held' | 'retired';
  support: string;
  counter: string;
  first_seen: number;
  updated_at: number;
  last_evidence_at: number | null;
};
export function selfReview(db: DatabaseSync) {
  const op = (
    table: string,
    keys: readonly string[],
    after: Record<string, MindValue> | null,
    before?: Record<string, MindValue>,
  ): Op => {
    const row = after ?? before!,
      key = keys.map(key => row[key]);
    return {
      module: 'self',
      op: table,
      id: JSON.stringify(key),
      before: (before ??
        db
          .prepare(`SELECT * FROM ${table} WHERE ${keys.map(key => `${key}=?`).join(' AND ')}`)
          .get(...(key as (string | number)[])) ??
        null) as MindValue,
      after,
    };
  };
  const jsonIds = (value: unknown) => JSON.parse(String(value)) as string[];
  function state(reviewed: Readonly<Record<string, number>> = {}) {
    const dispositions = db
      .prepare(
        "SELECT d.* FROM dispositions d LEFT JOIN json_each(?) r ON r.key=d.id WHERE status<>'retired' ORDER BY coalesce(r.value,-1),d.id LIMIT 64",
      )
      .all(JSON.stringify(reviewed));
    const autobiography = db.prepare('SELECT * FROM autobiography ORDER BY at DESC,id LIMIT 32').all();
    const relationshipEvents = db
      .prepare('SELECT * FROM relationship_events ORDER BY at DESC,id LIMIT 64')
      .all();
    const row = db
      .prepare('SELECT trust,ease,resonance FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1')
      .get()!;
    const basisIds = [
      ...new Set([
        ...db
          .prepare('SELECT support,counter FROM dispositions')
          .all()
          .flatMap(row => [...jsonIds(row.support), ...jsonIds(row.counter)]),
        ...db
          .prepare('SELECT episodes FROM autobiography')
          .all()
          .flatMap(row => jsonIds(row.episodes)),
        ...db
          .prepare('SELECT episode FROM relationship_events')
          .all()
          .flatMap(row => jsonIds(row.episode)),
      ]),
    ];
    const narrative = db
      .prepare('SELECT id,text FROM narrative ORDER BY live_from DESC,id DESC LIMIT 1')
      .get();
    const relationship = db
      .prepare('SELECT id,summary FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1')
      .get();
    const emptyWithoutBasis = (kind: string, row: Record<string, unknown> | undefined, text: unknown) =>
      !!row &&
      Number(row.id) > 0 &&
      text === '' &&
      !db.prepare('SELECT 1 FROM ground_basis WHERE kind=? AND version=? LIMIT 1').get(kind, Number(row.id));
    // Deliberate empty summaries retain basis; forgetting invalidations have none.
    const needsRebuild =
      emptyWithoutBasis('narrative', narrative, narrative?.text) ||
      emptyWithoutBasis('relationship', relationship, relationship?.summary);
    return { dispositions, autobiography, relationshipEvents, relationship: row, basisIds, needsRebuild };
  }
  const eligible = (basis: readonly EpisodeBasis[]) => {
    const independent = independentEpisodes(basis.filter(episode => !episode.rewound));
    return (
      independent.length >= 3 &&
      new Set(independent.map(episode => localDay(episode.createdAt).date)).size >= 3
    );
  };
  function plan(raw: unknown, context: ReviewContext) {
    const data = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const ops: Op[] = [],
      rejected: Rejection[] = [];
    const original = new Map(
      db
        .prepare('SELECT * FROM dispositions')
        .all()
        .map(row => [String(row.id), row as DispositionRow]),
    );
    // Historical rows have no evidence timestamp; journal the last known update as a conservative starting bound.
    const dispositions = new Map<string, DispositionRow>(
      [...original].map(([id, row]) => [
        id,
        {
          ...row,
          ...(row.last_evidence_at === null && row.status !== 'retired'
            ? { last_evidence_at: Number(row.updated_at) }
            : {}),
        },
      ]),
    );
    const reject = (id: string, value: unknown, reason: string) =>
      rejected.push({
        op: { module: 'self', op: 'review', id, before: null, after: safeRejectionDiagnostic(value) },
        reason,
      });
    const verdicts = new Map<string, 'keep' | 'weaken' | 'drop'>();
    const positions = new Map<string, { supportingEpisodes: string[]; opposingEpisodes: string[] }>();
    // Finish the entire verdict pass before examining any proposal.
    for (const value of Array.isArray(data.verdicts) ? data.verdicts : []) {
      const parsed = z
        .strictObject({
          candidate: z.string(),
          decision: z.enum(['keep', 'weaken', 'drop']),
          supportingEpisodes: z.array(z.string()),
          opposingEpisodes: z.array(z.string()),
        })
        .safeParse(value);
      if (!parsed.success) {
        reject('verdicts', value, 'invalid_verdict');
        continue;
      }
      const verdict = parsed.data;
      if (
        !context.candidates.some(candidate => candidate.id === verdict.candidate) ||
        verdicts.has(verdict.candidate)
      ) {
        reject('verdicts', value, 'unknown_or_duplicate_candidate');
        continue;
      }
      if (
        [...verdict.supportingEpisodes, ...verdict.opposingEpisodes].some(
          id => !context.episodes.some(episode => episode.id === id),
        )
      ) {
        reject('verdicts', value, 'unknown_episode_basis');
        continue;
      }
      if (verdict.supportingEpisodes.some(id => verdict.opposingEpisodes.includes(id))) {
        reject('verdicts', value, 'conflicting_episode_positions');
        continue;
      }
      verdicts.set(verdict.candidate, verdict.decision);
      positions.set(verdict.candidate, verdict);
    }
    for (const [id, decision] of verdicts) {
      const before = dispositions.get(id);
      if (before && before.status !== 'retired' && decision !== 'keep')
        dispositions.set(id, {
          ...before,
          strength: decision === 'weaken' ? before.strength * 0.5 : before.strength,
          status: decision === 'drop' ? 'retired' : 'candidate',
          updated_at: context.now,
        });
    }
    const recorded = {
      autobiography: new Set(
        db
          .prepare('SELECT value FROM autobiography,json_each(episodes)')
          .all()
          .map(row => String(row.value)),
      ),
      relationshipEvents: new Set(
        db
          .prepare('SELECT value FROM relationship_events,json_each(episode)')
          .all()
          .map(row => String(row.value)),
      ),
    };
    const valid = (candidate: string, evidence: readonly string[]) => {
      if (!verdicts.has(candidate)) throw new Error('counterexample_verdict_required');
      if (verdicts.get(candidate) === 'drop') throw new Error('candidate_abandoned');
      if (evidence.some(id => !context.episodes.some(episode => episode.id === id)))
        throw new Error('unknown_episode_basis');
    };
    const covered = new Set(
      state().basisIds.filter(id => context.episodes.some(episode => episode.id === id)),
    );
    const impacts = { trust: 0, ease: 0, resonance: 0 };
    const seen = new Set<string>();
    for (const [field, schema] of [
      ['dispositions', disposition],
      ['autobiography', biography],
      ['relationshipEvents', event],
    ] as const) {
      for (const [index, item] of (Array.isArray(data[field]) ? data[field] : []).entries()) {
        const parsed = schema.safeParse(item),
          path = `${field}[${index}]`;
        if (index >= 8 || !parsed.success) {
          reject(path, item, 'invalid_review_proposal');
          continue;
        }
        const value = parsed.data;
        try {
          valid(value.candidate, value.episodes);
          const evidence = [...new Set(value.episodes)];
          const position = positions.get(value.candidate)!;
          if (evidence.some(id => !position.supportingEpisodes.includes(id)))
            throw new Error('episode_not_listed_as_support');
          if (field === 'dispositions') {
            if (seen.has(value.candidate)) throw new Error('duplicate_disposition');
            const parsedDisp = disposition.parse(value);
            const dispGuard = guardMemoryTextFields({ prose: { statement: parsedDisp.statement } });
            if (dispGuard.blocked) throw new Error('secret_or_pii_blocked');
            const proposed = { ...parsedDisp, statement: dispGuard.prose.statement ?? parsedDisp.statement };
            seen.add(value.candidate);
            const source = dispositions.get(value.candidate);
            const normalized = normalizeStatement(proposed.statement);
            const matching = [...dispositions.values()]
              .filter(row => row.status !== 'retired' && normalizeStatement(row.statement) === normalized)
              .sort(
                (a, b) =>
                  Number(b.status === 'held') - Number(a.status === 'held') ||
                  a.first_seen - b.first_seen ||
                  a.id.localeCompare(b.id),
              );
            const before = matching[0] ?? (source?.status !== 'retired' ? source : undefined);
            const priorSupport = new Set(before ? jsonIds(before.support) : []);
            const support = [
              ...new Set([
                ...priorSupport,
                ...(source && source.status !== 'retired' ? jsonIds(source.support) : []),
                ...evidence,
              ]),
            ].filter(id => !position.opposingEpisodes.includes(id));
            const basis = context.episodes.filter(episode => support.includes(episode.id));
            const decision = before
              ? (verdicts.get(before.id) ?? verdicts.get(value.candidate))
              : verdicts.get(value.candidate);
            const held = decision === 'keep' && (before?.status === 'held' || eligible(basis));
            const added = !before || support.some(id => !priorSupport.has(id));
            const id = before?.id ?? randomUUID();
            const strength =
              decision === 'weaken' && before
                ? Number(original.get(id)?.strength ?? before.strength) * 0.5
                : Math.min(1, independentEpisodes(basis).length / 6) * (decision === 'weaken' ? 0.5 : 1);
            dispositions.set(id, {
              id,
              kind: proposed.kind,
              statement:
                before && normalizeStatement(before.statement) === normalized
                  ? before.statement
                  : proposed.statement,
              strength,
              status: held ? 'held' : 'candidate',
              support: JSON.stringify(support),
              counter: JSON.stringify(
                [
                  ...new Set([...(before ? jsonIds(before.counter) : []), ...position.opposingEpisodes]),
                ].filter(id => !position.supportingEpisodes.includes(id)),
              ),
              first_seen: before?.first_seen ?? context.now,
              updated_at: context.now,
              last_evidence_at: added ? context.now : before!.last_evidence_at,
            });
            if (
              source &&
              source.id !== id &&
              source.status !== 'retired' &&
              normalizeStatement(source.statement) === normalized
            )
              dispositions.set(source.id, { ...source, status: 'retired', updated_at: context.now });
          } else if (field === 'autobiography') {
            if (!evidence.some(id => !recorded.autobiography.has(id)))
              throw new Error('duplicate_episode_support');
            const parsedBio = biography.parse(value);
            const bioGuard = guardMemoryTextFields({ prose: { text: parsedBio.text } });
            if (bioGuard.blocked) throw new Error('secret_or_pii_blocked');
            const proposed = { ...parsedBio, text: bioGuard.prose.text ?? parsedBio.text };
            for (const id of evidence) recorded.autobiography.add(id);
            ops.push(
              op('autobiography', ['id'], {
                id: randomUUID(),
                at: context.now,
                text: proposed.text,
                episodes: JSON.stringify(evidence),
                created_at: context.now,
              }),
            );
          } else {
            if (!evidence.some(id => !recorded.relationshipEvents.has(id)))
              throw new Error('duplicate_episode_support');
            const parsedEvent = event.parse(value),
              id = randomUUID();
            if (
              typeof data.relationshipSummary !== 'string' ||
              !Array.isArray(data.summaryEpisodes) ||
              !evidence.every(id => (data.summaryEpisodes as unknown[]).includes(id))
            )
              throw new Error('relationship_summary_required');
            const eventGuard = guardMemoryTextFields({ prose: { text: parsedEvent.text } });
            if (eventGuard.blocked) throw new Error('secret_or_pii_blocked');
            const proposed = { ...parsedEvent, text: eventGuard.prose.text ?? parsedEvent.text };
            ops.push(
              op('relationship_events', ['id'], {
                id,
                kind: proposed.kind,
                text: proposed.text,
                episode: JSON.stringify(evidence),
                at: context.now,
              }),
              op('relationship_impacts', ['event_id'], { event_id: id, ...proposed.impact }),
            );
            for (const id of evidence) recorded.relationshipEvents.add(id);
            for (const dim of ['trust', 'ease', 'resonance'] as const) impacts[dim] += proposed.impact[dim];
          }
          for (const id of evidence) covered.add(id);
        } catch (error) {
          reject(path, item, error instanceof Error ? error.message : 'invalid_review');
        }
      }
    }
    const summaryIds = Array.isArray(data.summaryEpisodes)
      ? [...new Set(data.summaryEpisodes.filter((id): id is string => typeof id === 'string'))]
      : [];
    if (summaryIds.length && summaryIds.every(id => covered.has(id))) {
      for (const kind of ['narrative', 'relationship'] as const) {
        const rawValue = kind === 'narrative' ? data.narrative : data.relationshipSummary;
        if (typeof rawValue !== 'string' || rawValue.length > 4000) continue;
        const sumGuard = guardMemoryTextFields({ prose: { value: rawValue } });
        if (sumGuard.blocked) {
          reject(kind, null, 'secret_or_pii_blocked');
          continue;
        }
        const value = sumGuard.prose.value ?? rawValue;
        const id = Number(db.prepare(`SELECT coalesce(max(id),0)+1 AS id FROM ${kind}`).get()!.id),
          live = localDay(context.now).nextStart;
        const prior = db.prepare('SELECT * FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1').get()!;
        const after =
          kind === 'narrative'
            ? { id, text: value, generation: id, live_from: live, updated_at: context.now }
            : {
                id,
                trust: clip(Number(prior.trust) + clip(0.01 * impacts.trust, -0.02, 0.02)),
                ease: clip(Number(prior.ease) + clip(0.01 * impacts.ease, -0.02, 0.02)),
                resonance: clip(Number(prior.resonance) + clip(0.01 * impacts.resonance, -0.02, 0.02)),
                summary: value,
                live_from: live,
                updated_at: context.now,
              };
        ops.push(op(kind, ['id'], after));
        for (const episode_id of summaryIds)
          ops.push(op('ground_basis', ['kind', 'version', 'episode_id'], { kind, version: id, episode_id }));
      }
    } else if (data.narrative || data.relationshipSummary)
      reject('summaryEpisodes', data.summaryEpisodes, 'summary_requires_underlying_evidence');
    if (!ops.some(operation => operation.op === 'relationship')) {
      for (let i = ops.length - 1; i >= 0; i--)
        if (ops[i]!.op === 'relationship_events' || ops[i]!.op === 'relationship_impacts') {
          if (ops[i]!.op === 'relationship_events')
            reject('relationshipEvents', ops[i]!.after, 'relationship_summary_rejected');
          ops.splice(i, 1);
        }
    }
    const date = (at: number) => Date.parse(`${localDay(at).date}T00:00:00Z`);
    for (const [id, row] of dispositions)
      if (
        row.status === 'candidate' &&
        (date(context.now) - date(Number(row.last_evidence_at))) / 86400000 > CANDIDATE_EVIDENCE_DAYS
      )
        dispositions.set(id, { ...row, status: 'retired', updated_at: context.now });
    const candidates = [...dispositions.values()]
      .filter(row => row.status === 'candidate')
      .sort(
        (a, b) =>
          a.strength - b.strength ||
          Number(a.last_evidence_at) - Number(b.last_evidence_at) ||
          a.id.localeCompare(b.id),
      );
    for (const row of candidates.slice(0, Math.max(0, candidates.length - CANDIDATE_DISPOSITION_LIMIT)))
      dispositions.set(row.id, { ...row, status: 'retired', updated_at: context.now });
    const changes = [...dispositions.values()]
      .filter(row => {
        const before = original.get(row.id);
        return !before || Object.keys(row).some(key => row[key] !== before[key]);
      })
      .map(row => op('dispositions', ['id'], row, original.get(row.id)));
    ops.unshift(...changes);
    return { ops, rejected, verdicts };
  }
  function forget(ids: readonly string[], remaining: readonly EpisodeBasis[], now: number): readonly Op[] {
    const forgotten = new Set(ids),
      ops: Op[] = [];
    for (const row of db.prepare('SELECT * FROM dispositions').all()) {
      const support = jsonIds(row.support).filter(id => !forgotten.has(id)),
        counter = jsonIds(row.counter).filter(id => !forgotten.has(id));
      if (support.length !== jsonIds(row.support).length || counter.length !== jsonIds(row.counter).length)
        ops.push(
          op('dispositions', ['id'], {
            ...row,
            support: JSON.stringify(support),
            counter: JSON.stringify(counter),
            status:
              row.status === 'held' && !eligible(remaining.filter(episode => support.includes(episode.id)))
                ? 'candidate'
                : String(row.status),
            updated_at: now,
          } as Record<string, MindValue>),
        );
    }
    for (const row of db.prepare('SELECT * FROM autobiography').all()) {
      const sources = jsonIds(row.episodes),
        kept = sources.filter(id => !forgotten.has(id));
      if (kept.length !== sources.length)
        ops.push(
          op(
            'autobiography',
            ['id'],
            kept.length ? ({ ...row, episodes: JSON.stringify(kept) } as Record<string, MindValue>) : null,
            row as Record<string, MindValue>,
          ),
        );
    }
    for (const row of db.prepare('SELECT * FROM relationship_events').all()) {
      const sources = jsonIds(row.episode),
        kept = sources.filter(id => !forgotten.has(id));
      if (kept.length === sources.length) continue;
      if (!kept.length) {
        const impact = db.prepare('SELECT * FROM relationship_impacts WHERE event_id=?').get(String(row.id));
        if (impact)
          ops.push(op('relationship_impacts', ['event_id'], null, impact as Record<string, MindValue>));
      }
      ops.push(
        op(
          'relationship_events',
          ['id'],
          kept.length ? ({ ...row, episode: JSON.stringify(kept) } as Record<string, MindValue>) : null,
          row as Record<string, MindValue>,
        ),
      );
    }
    const basis = db
      .prepare('SELECT * FROM ground_basis')
      .all()
      .filter(row => forgotten.has(String(row.episode_id)));
    for (const row of basis)
      ops.push(op('ground_basis', ['kind', 'version', 'episode_id'], null, row as Record<string, MindValue>));
    for (const kind of ['narrative', 'relationship'] as const) {
      const today = localDay(now).start,
        current = db
          .prepare(`SELECT * FROM ${kind} WHERE live_from<=? ORDER BY live_from DESC,id DESC LIMIT 1`)
          .get(today);
      const affected = [...new Set(basis.filter(row => row.kind === kind).map(row => Number(row.version)))];
      const dates = new Set<number>();
      for (const id of affected) {
        const row = db.prepare(`SELECT * FROM ${kind} WHERE id=?`).get(id)!;
        if (Number(row.live_from) >= today || current?.id === row.id)
          dates.add(Math.max(today, Number(row.live_from)));
      }
      let id = Number(db.prepare(`SELECT coalesce(max(id),0)+1 AS id FROM ${kind}`).get()!.id);
      for (const live of dates) {
        const prior = db.prepare('SELECT * FROM relationship ORDER BY live_from DESC,id DESC LIMIT 1').get()!;
        ops.push(
          op(
            kind,
            ['id'],
            kind === 'narrative'
              ? { id, text: '', generation: id, live_from: live, updated_at: now }
              : {
                  id,
                  trust: Number(prior.trust),
                  ease: Number(prior.ease),
                  resonance: Number(prior.resonance),
                  summary: '',
                  live_from: live,
                  updated_at: now,
                },
          ),
        );
        id++;
      }
    }
    return ops;
  }
  return { state, plan, forget };
}
