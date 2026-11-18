import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { soakTrend, summarizeC3 } from '../bench/c3-results.js';

test('soak variance reconstructs independent intervals from cumulative moments', () => {
  const checkpoint = (day: number, n: number, sum: number, squares: number) => ({ day, ranges: Object.fromEntries(['valence', 'arousal', 'dominance'].map(dim => [`mood.${dim}`, { n, sum, squares }])) });
  const rows = soakTrend({ checkpoints: [checkpoint(10, 2, 4, 10), checkpoint(20, 4, 16, 84)] });
  assert.equal(rows[0].mood.valence.intervalVariance, 1);
  assert.equal(rows[1].mood.valence.intervalVariance, 1);
  assert.equal(rows[1].mood.valence.cumulativeVariance, 5);
  assert.equal(rows[1].mood.valence.intervalSamples, 2);
});

test('C3 report keeps failed and invalid slots out of scored silence, preserves partial prefixes and requires exploration coverage', async () => {
  const soak = JSON.parse(await readFile(new URL('../bench/results/soak-heavy-fts.json', import.meta.url), 'utf8'));
  const results = [
    { kind: 'awareness', rep: 1, completed: true, details: { judgment: { aware: false } } },
    { kind: 'presence', rep: 1, completed: true, details: { emptySource: { empty: true, rejected: [] }, unworthySource: { empty: true, rejected: ['invalid_waking_output'] } } },
    { kind: 'exploration', rep: 1, completed: true, details: { explorationRuns: 0, pendingObservations: 0 }, events: { escape: 0 } },
    { kind: 'soak7', rep: 2, completed: false, error: 'foreground_failed', details: { days: [{ day: 1, moods: [{ valence: 0.2, arousal: 0.3, dominance: -0.1 }] }] } },
  ];
  const report = summarizeC3(soak, { results, usage: [], attempts: [], voids: [], foreground: 'fake-luna', mind: 'fake-terra' });
  assert.equal(report.live.awareness.measured, 1);
  assert.equal(report.live.awareness.successes, 0);
  assert.equal(report.live.quietSource.measured, 0);
  assert.equal(report.live.emptySource.measured, 1);
  assert.equal(report.gates.explorationEscapes.passed, false);
  assert.equal(report.live.soak7[1]!.days.length, 1);
  assert.equal(report.conclusion.liveBaseline, 'Incomplete');
  assert.equal(report.conclusion.deterministic, 'Passed');
  const day90 = soak.checkpoints.find((row: any) => row.day === 90);
  day90.preTurn.p95 = 15;
  day90.ranges['mood.valence'] = { n: 2, sum: 0, squares: 0.2 };
  const failed = summarizeC3(soak, { results, usage: [], attempts: [], voids: [], foreground: 'fake-luna', mind: 'fake-terra' });
  assert.equal(failed.conclusion.deterministic, 'Failed');
  assert.equal(failed.gates.preTurn90.passed, false);
  assert.equal(failed.gates.valenceVariance90.passed, false);
});
