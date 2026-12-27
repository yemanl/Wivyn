import { EMOTION_VIEW_SCHEMA } from './views.js';
import { join } from 'node:path';
import { APPLIED_SCHEMA, openMindStore } from '../../runtime/mind-store.js';
import { rowParticipant, type RowTable } from '../../runtime/mind-rows.js';
import { detectSecrets } from '../../runtime/mind-secrets.js';
import type { MindValue, Op, TurnRef } from '../../runtime/mind.js';
import type { Concern, Drive, EmotionApi, Mood } from './types.js';
import {
  checkParameters,
  clip,
  decay,
  decayMood,
  emotionParameters,
  eventMood,
  type EmotionParameters,
} from './dynamics.js';
export const drives: readonly Drive[] = ['competence', 'coherence', 'connection', 'autonomy'];
const padCheck =
  'CHECK(valence BETWEEN -1 AND 1 AND arousal BETWEEN -1 AND 1 AND dominance BETWEEN -1 AND 1)';
const SCHEMA = `CREATE TABLE mood(id INTEGER PRIMARY KEY CHECK(id=1), valence REAL NOT NULL, arousal REAL NOT NULL, dominance REAL NOT NULL, felt TEXT, at INTEGER NOT NULL, ${padCheck});
CREATE TABLE mood_samples(at INTEGER PRIMARY KEY, valence REAL, arousal REAL, dominance REAL, ${padCheck});
CREATE TABLE temperament(id INTEGER PRIMARY KEY CHECK(id=1), valence REAL NOT NULL DEFAULT 0, arousal REAL NOT NULL DEFAULT 0, dominance REAL NOT NULL DEFAULT 0, gain REAL NOT NULL DEFAULT 1 CHECK(gain BETWEEN 0.5 AND 2), updated_at INTEGER, ${padCheck});
CREATE TABLE temperament_history(at INTEGER PRIMARY KEY, valence REAL, arousal REAL, dominance REAL, gain REAL, changeset_id TEXT NOT NULL, basis TEXT NOT NULL);
CREATE TABLE appraisals(conversation_id TEXT NOT NULL, request_id TEXT NOT NULL, novelty INTEGER NOT NULL CHECK(novelty BETWEEN -2 AND 2), agency INTEGER NOT NULL CHECK(agency BETWEEN -2 AND 2), relational INTEGER NOT NULL CHECK(relational BETWEEN -2 AND 2), drive_impact TEXT NOT NULL, felt TEXT NOT NULL, dv REAL NOT NULL, da REAL NOT NULL, dd REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(conversation_id,request_id));
CREATE TABLE drives(name TEXT PRIMARY KEY CHECK(name IN ('competence','coherence','connection','autonomy')), level REAL NOT NULL DEFAULT 0.5 CHECK(level BETWEEN 0 AND 1), sensitivity REAL NOT NULL DEFAULT 1 CHECK(sensitivity BETWEEN 0.6 AND 1.4), updated_at INTEGER);
CREATE TABLE habituation(key TEXT PRIMARY KEY, level REAL NOT NULL CHECK(level BETWEEN 0 AND 1), updated_at INTEGER NOT NULL);
CREATE TABLE concerns(id TEXT PRIMARY KEY, summary TEXT NOT NULL, when_to_surface TEXT NOT NULL, horizon_at INTEGER, intensity REAL NOT NULL CHECK(intensity BETWEEN 0 AND 1), status TEXT NOT NULL CHECK(status IN ('open','surfaced','resolved','released','dormant')), origin_conversation TEXT, origin_request TEXT, surfaced_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
${APPLIED_SCHEMA}
INSERT INTO mood VALUES(1,0,0,0,NULL,0);
INSERT INTO temperament VALUES(1,0,0,0,1,NULL);
INSERT INTO drives(name) VALUES('competence'),('coherence'),('connection'),('autonomy');`;
const config = (keys: string[], columns: string): RowTable => ({ keys, columns: columns.split(' ') });
const tables = {
  temperament: config(['id'], 'id valence arousal dominance gain updated_at'),
  temperament_history: config(['at'], 'at valence arousal dominance gain changeset_id basis'),
  mood: config(['id'], 'id valence arousal dominance felt at'),
  mood_samples: config(['at'], 'at valence arousal dominance'),
  appraisals: config(
    ['conversation_id', 'request_id'],
    'conversation_id request_id novelty agency relational drive_impact felt dv da dd at',
  ),
  drives: config(['name'], 'name level sensitivity updated_at'),
  habituation: config(['key'], 'key level updated_at'),
  concerns: config(
    ['id'],
    'id summary when_to_surface horizon_at intensity status origin_conversation origin_request surfaced_at created_at updated_at',
  ),
};
export async function openEmotionStore(
  directory: string,
  now: () => number,
  p: EmotionParameters = emotionParameters,
  changed: () => void = () => {},
) {
  checkParameters(p);
  const db = await openMindStore(join(directory, 'emotion.sqlite'), [SCHEMA, EMOTION_VIEW_SCHEMA]);
  const rows = await rowParticipant(db, 'emotion', tables, now, () => changed(), true);
  function op(table: keyof typeof tables, after: Record<string, MindValue>): Op {
    const id = JSON.stringify(tables[table].keys.map(key => after[key]));
    const base = { module: 'emotion' as const, op: table, id, before: null, after };
    return { ...base, before: rows.read(base) };
  }
  function moodAt(at: number): Mood {
    const row = db.prepare('SELECT * FROM mood WHERE id=1').get()!;
    const baseline = db.prepare('SELECT * FROM temperament WHERE id=1').get()!;
    return {
      ...decayMood(row as unknown as Mood, baseline as unknown as Mood, at - Number(row.at), p),
      felt: row.felt as string | null,
      at,
    };
  }
  function resonate(markers: Parameters<EmotionApi['resonate']>[0], at: number): Mood {
    const from = moodAt(at);
    if (
      markers.some(
        marker =>
          !Number.isFinite(marker.weight) ||
          marker.weight < 0 ||
          [marker.valence, marker.arousal, marker.dominance].some(
            v => !Number.isFinite(v) || Math.abs(v) > 1,
          ),
      )
    )
      throw new Error('invalid_marker');
    const total = markers.reduce((sum, m) => sum + m.weight, 0);
    if (!total) return from;
    const result = { ...from };
    for (const dim of ['valence', 'arousal', 'dominance'] as const)
      result[dim] = clip(
        from[dim] +
          p.resonance * markers.reduce((sum, m) => sum + (m.weight / total) * (m[dim] - from[dim]), 0),
      );
    return result;
  }
  function appraise(input: Parameters<EmotionApi['appraise']>[0], at: number): readonly Op[] {
    if (
      [input.novelty, input.agency, input.relational, ...drives.map(d => input.drives[d])].some(
        v => !Number.isInteger(v) || v < -2 || v > 2,
      )
    )
      throw new Error('invalid_ordinal');
    const driveRows = db.prepare('SELECT * FROM drives ORDER BY name').all();
    const sum = driveRows.reduce((sum, d) => sum + Number(d.sensitivity), 0);
    const c =
      driveRows.reduce((sum, d) => sum + Number(d.sensitivity) * input.drives[d.name as Drive], 0) / sum;
    const praise = input.relational > 0 && drives.every(d => input.drives[d] >= 0);
    const key = praise
      ? 'praise'
      : `${Math.sign(input.novelty)}:${Math.sign(input.agency)}:${Math.sign(input.relational)}`;
    const habit = db.prepare('SELECT * FROM habituation WHERE key=?').get(key);
    const h = habit
      ? decay(Number(habit.level), 0, at - Number(habit.updated_at), p.habitHours * 3600000)
      : 0;
    const gain = Number(db.prepare('SELECT gain FROM temperament WHERE id=1').get()!.gain);
    const delta = {
      valence: p.kv * c,
      arousal: p.ka * (Math.abs(input.novelty) + 0.5 * Math.abs(c)),
      dominance: p.kd * input.agency,
    };
    if (
      [input.from.valence, input.from.arousal, input.from.dominance].some(
        v => !Number.isFinite(v) || Math.abs(v) > 1,
      )
    )
      throw new Error('invalid_mood');
    const mood = eventMood(input.from, delta, gain, h);
    const ops = [
      op('mood', { id: 1, ...mood, felt: input.felt, at }),
      op('mood_samples', { ...mood, at }),
      op('appraisals', {
        conversation_id: input.turn.conversationId,
        request_id: input.turn.requestId,
        novelty: input.novelty,
        agency: input.agency,
        relational: input.relational,
        drive_impact: JSON.stringify(input.drives),
        felt: input.felt,
        dv: mood.valence - input.from.valence,
        da: mood.arousal - input.from.arousal,
        dd: mood.dominance - input.from.dominance,
        at,
      }),
      op('habituation', { key, level: h + (praise ? p.praiseRate : p.habitRate) * (1 - h), updated_at: at }),
    ];
    for (const d of driveRows)
      ops.push(
        op('drives', {
          ...d,
          level: clip(
            decay(Number(d.level), 0.5, at - Number(d.updated_at ?? at), p.driveDays * 86400000) +
              p.driveRate * input.drives[d.name as Drive] * (1 - h),
            0,
            1,
          ),
          updated_at: at,
        } as never),
      );
    return ops;
  }
  function concerns(): readonly Concern[] {
    return db
      .prepare(
        "SELECT * FROM concerns WHERE status IN ('open','surfaced','dormant') ORDER BY intensity DESC,id",
      )
      .all()
      .map(row => ({
        id: String(row.id),
        summary: String(row.summary),
        whenToSurface: String(row.when_to_surface),
        horizonAt: row.horizon_at as number | null,
        intensity: Number(row.intensity),
        status: row.status as Concern['status'],
      }));
  }
  function dueConcerns(at: number, text: string): readonly Concern[] {
    return db
      .prepare(
        "SELECT * FROM concerns WHERE status IN ('open','surfaced','dormant') ORDER BY intensity DESC,id",
      )
      .all()
      .filter(
        row =>
          (row.horizon_at !== null && Number(row.horizon_at) <= at) ||
          (String(row.when_to_surface).length > 0 &&
            text.toLowerCase().includes(String(row.when_to_surface).toLowerCase())),
      )
      .map(row => ({
        id: String(row.id),
        summary: String(row.summary),
        whenToSurface: String(row.when_to_surface),
        horizonAt: row.horizon_at as number | null,
        intensity: Number(row.intensity),
        status: row.status as Concern['status'],
      }));
  }
  function concern(
    change: {
      id: string;
      summary?: string;
      whenToSurface?: string;
      horizonAt?: number | null;
      intensity?: number;
      status: Concern['status'];
      turn?: TurnRef;
    },
    at: number,
  ): Op {
    if (!change.id || change.id.length > 128 || detectSecrets(change.id).length > 0) {
      throw new Error('invalid_concern_id');
    }
    const before = db.prepare('SELECT * FROM concerns WHERE id=?').get(change.id);
    if (!before && change.status !== 'open') throw new Error('concern_must_open');
    const transitions: Record<Concern['status'], readonly Concern['status'][]> = {
      open: ['open', 'surfaced', 'resolved', 'released', 'dormant'],
      surfaced: ['surfaced', 'resolved', 'released', 'dormant'],
      dormant: ['dormant', 'surfaced', 'resolved', 'released'],
      resolved: ['resolved'],
      released: ['released'],
    };
    if (before && !transitions[before.status as Concern['status']].includes(change.status))
      throw new Error('invalid_concern_transition');
    return op('concerns', {
      id: change.id,
      summary: change.summary ?? String(before?.summary ?? ''),
      when_to_surface: change.whenToSurface ?? String(before?.when_to_surface ?? ''),
      horizon_at:
        change.horizonAt === undefined ? ((before?.horizon_at as number | null) ?? null) : change.horizonAt,
      intensity: change.intensity ?? Number(before?.intensity ?? 0.5),
      status: change.status,
      origin_conversation:
        (before?.origin_conversation as string | null) ?? change.turn?.conversationId ?? null,
      origin_request: (before?.origin_request as string | null) ?? change.turn?.requestId ?? null,
      surfaced_at: change.status === 'surfaced' ? at : ((before?.surfaced_at as number | null) ?? null),
      created_at: Number(before?.created_at ?? at),
      updated_at: at,
    });
  }
  const validate = rows.participant.validate;
  rows.participant.validate = (ops, context) => {
    const rejected = ops.flatMap(op =>
      context.origin !== 'sleep' &&
      op.op === 'drives' &&
      op.before !== null &&
      op.after !== null &&
      (op.before as Record<string, MindValue>).sensitivity !==
        (op.after as Record<string, MindValue>).sensitivity
        ? [{ op, reason: 'sensitivity_requires_sleep' }]
        : [],
    );
    rejected.push(
      ...ops
        .filter(
          op => (op.op === 'temperament' || op.op === 'temperament_history') && context.origin !== 'sleep',
        )
        .map(op => ({ op, reason: 'temperament_requires_sleep' })),
    );
    return [
      ...rejected,
      ...validate(
        ops.filter(op => !rejected.some(r => r.op === op)),
        context,
      ),
    ];
  };
  return {
    db,
    participant: rows.participant,
    rewind(turns: readonly TurnRef[], mode: 'remember' | 'erase') {
      if (mode === 'erase') return [];
      return db
        .prepare(
          "SELECT c.* FROM concerns c JOIN json_each(?) t ON c.origin_conversation=json_extract(t.value,'$.conversationId') AND c.origin_request=json_extract(t.value,'$.requestId') WHERE c.status IN ('open','surfaced')",
        )
        .all(JSON.stringify(turns))
        .map(row =>
          op('concerns', { ...row, status: 'dormant', updated_at: now() } as Record<string, MindValue>),
        );
    },
    moodAt,
    resonate,
    appraise,
    dueConcerns,
    concern,
    concerns,
    settle: (from: Mood, at: number) => [
      op('mood', { id: 1, ...from, at }),
      op('mood_samples', { valence: from.valence, arousal: from.arousal, dominance: from.dominance, at }),
    ],
    pressure: (_at: number) =>
      Number(
        db.prepare("SELECT count(*)*.5 AS pressure FROM concerns WHERE status IN ('open','surfaced')").get()!
          .pressure,
      ),
    close() {
      db.close();
    },
  };
}
