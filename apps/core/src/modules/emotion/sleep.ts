import type { DatabaseSync } from 'node:sqlite';
import { localDay } from '../../runtime/local-day.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { clip, decay } from './dynamics.js';
import { drives } from './store.js';
const dimensions = ['valence', 'arousal', 'dominance'] as const;
export function emotionSleep(db: DatabaseSync) {
  function plan(now: number, changesetId: string): readonly Op[] {
    if (db.prepare('SELECT 1 FROM temperament_history WHERE at=?').get(now)) return [];
    const day = localDay(now),
      window = new Date(day.start);
    window.setDate(window.getDate() - 13);
    window.setHours(0, 0, 0, 0);
    const month = new Date(day.start);
    month.setDate(1);
    month.setHours(0, 0, 0, 0);
    const samples = db
      .prepare('SELECT * FROM mood_samples WHERE at>=? AND at<=? ORDER BY at')
      .all(window.getTime(), now);
    const activeDays = new Set(samples.map(row => localDay(Number(row.at)).date)).size;
    const means = Object.fromEntries(
      dimensions.map(dim => [
        dim,
        samples.reduce((sum, row) => sum + Number(row[dim]), 0) / (samples.length || 1),
      ]),
    ) as Record<(typeof dimensions)[number], number>;
    const variance =
      samples.reduce((sum, row) => sum + (Number(row.valence) - means.valence) ** 2, 0) /
      (samples.length || 1);
    const baseline = db.prepare('SELECT * FROM temperament WHERE id=1').get()!;
    const history = db
      .prepare('SELECT at,basis FROM temperament_history WHERE at>=? AND at<=?')
      .all(month.getTime(), now)
      .map(row => ({
        at: Number(row.at),
        basis: JSON.parse(String(row.basis)) as {
          delta?: Record<string, number>;
          sensitivityDelta?: Record<string, number>;
        },
      }));
    const used = (key: string, sensitivity = false, daily = false) =>
      history
        .filter(row => !daily || localDay(row.at).date === day.date)
        .reduce(
          (sum, row) =>
            sum + Math.abs((sensitivity ? row.basis.sensitivityDelta : row.basis.delta)?.[key] ?? 0),
          0,
        );
    const delta = Object.fromEntries(
      dimensions.map(dim => {
        const room = Math.max(0, Math.min(0.02 - used(dim, false, true), 0.1 - used(dim)));
        return [
          dim,
          activeDays >= 5 ? clip(0.02 * clip(means[dim] - Number(baseline[dim])), -room, room) : 0,
        ];
      }),
    ) as Record<(typeof dimensions)[number], number>;
    const gain = samples.length
      ? clip(Number(baseline.gain) * Math.exp(2 * (0.18 ** 2 - variance)), 0.5, 2)
      : Number(baseline.gain);
    const driveRows = db.prepare('SELECT * FROM drives ORDER BY name').all();
    const appraisals = db
      .prepare('SELECT drive_impact FROM appraisals WHERE at>=? AND at<=?')
      .all(window.getTime(), now)
      .map(row => JSON.parse(String(row.drive_impact)) as Record<string, number>);
    const impacts = drives.map(
      name => appraisals.reduce((sum, row) => sum + row[name]!, 0) / (appraisals.length || 1),
    );
    const meanImpact = impacts.reduce((sum, value) => sum + value, 0) / 4;
    const current = drives.map(name => Number(driveRows.find(row => row.name === name)!.sensitivity));
    const lower = drives.map((name, i) => Math.max(0.6, current[i]! - Math.max(0, 0.1 - used(name, true))));
    const upper = drives.map((name, i) => Math.min(1.4, current[i]! + Math.max(0, 0.1 - used(name, true))));
    const target = current.map((value, i) => value + 0.02 * (impacts[i]! - meanImpact));
    // Projection onto the bounded sum plane preserves both monthly movement budgets and the total sensitivity.
    let lo = -4,
      hi = 4;
    for (let i = 0; i < 80; i++) {
      const shift = (lo + hi) / 2;
      const sum = target.reduce((sum, value, j) => sum + clip(value + shift, lower[j]!, upper[j]!), 0);
      if (sum < 4) lo = shift;
      else hi = shift;
    }
    const sensitivities = target.map((value, i) => clip(value + (lo + hi) / 2, lower[i]!, upper[i]!));
    let residual = 4 - sensitivities.reduce((sum, value) => sum + value, 0);
    for (let i = 0; i < 4; i++) {
      const correction = clip(residual, lower[i]! - sensitivities[i]!, upper[i]! - sensitivities[i]!);
      sensitivities[i]! += correction;
      residual -= correction;
    }
    const sensitivityDelta = Object.fromEntries(
      drives.map((name, i) => [name, sensitivities[i]! - current[i]!]),
    );
    const op = (table: string, keys: readonly string[], after: Record<string, MindValue>): Op => ({
      module: 'emotion',
      op: table,
      id: JSON.stringify(keys.map(key => after[key])),
      before: (db
        .prepare(`SELECT * FROM ${table} WHERE ${keys.map(key => `${key}=?`).join(' AND ')}`)
        .get(...keys.map(key => after[key] as string | number)) ?? null) as MindValue,
      after,
    });
    const after: Record<string, MindValue> = {
      ...baseline,
      ...Object.fromEntries(dimensions.map(dim => [dim, Number(baseline[dim]) + delta[dim]])),
      gain,
      updated_at: now,
    };
    const ops = [
      op('temperament', ['id'], after as Record<string, MindValue>),
      op('temperament_history', ['at'], {
        at: now,
        valence: Number(after.valence),
        arousal: Number(after.arousal),
        dominance: Number(after.dominance),
        gain,
        changeset_id: changesetId,
        basis: JSON.stringify({
          activeDays,
          mean: means,
          variance,
          windowStart: window.getTime(),
          delta,
          sensitivityDelta,
        }),
      }),
    ];
    for (const [i, name] of drives.entries()) {
      const row = driveRows.find(row => row.name === name)!;
      ops.push(
        op('drives', ['name'], { ...row, sensitivity: sensitivities[i]! } as Record<string, MindValue>),
      );
    }
    for (const row of db.prepare('SELECT * FROM habituation').all())
      ops.push(
        op('habituation', ['key'], {
          ...row,
          level: decay(Number(row.level), 0, now - Number(row.updated_at), 24 * 3600000),
          updated_at: now,
        } as Record<string, MindValue>),
      );
    return ops;
  }
  return { plan };
}
