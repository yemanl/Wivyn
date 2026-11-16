import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregateSoak, compactEvidence, serializeAggregate } from '../bench/soak-results.js';

test('aggregate soak evidence conserves request usage, faults, compaction identity and daily measurements', () => {
  const source = {
    snapshots: [1, 10, 90].map(day => ({ day, counts: { nodes: day * 3 }, tables: { memory: { nodes: day * 3 } }, mood: { valence: .1, arousal: .2, dominance: 0, felt: 'Synthetic event text' }, preTurn: { p50: day / 100, p95: day / 50 }, modelUsage: { introspection: { requests: 2, inputTokens: 30 } } })),
    usage: [{ day: 1, kind: 'introspection', input: 20, output: 4, fault: null }, { day: 1, kind: 'introspection', input: 10, output: 2, fault: 'bad_json' }, { day: 10, kind: 'sleep1', input: 40, output: 3, fault: null }],
    compactions: [{ task: 'same', day: 1, elapsedMs: 2, degraded: false }, { task: 'same', day: 1, elapsedMs: 4, degraded: true }, { task: 'other', day: 10, elapsedMs: 6, degraded: false }],
  };
  const aggregate = aggregateSoak(source);
  assert.deepEqual(aggregate.usageTotals, { introspection: { requests: 2, inputTokens: 30, outputTokens: 6, faults: { bad_json: 1 } }, sleep1: { requests: 1, inputTokens: 40, outputTokens: 3, faults: {} } });
  assert.deepEqual(aggregate.daily.map(row => ({ day: row.day, preTurn: row.preTurn, counts: row.counts })), source.snapshots.map(row => ({ day: row.day, preTurn: row.preTurn, counts: row.counts })));
  assert.deepEqual(aggregate.checkpoints.map(row => row.day), [10, 90]);
  assert.equal(aggregate.compactionSummary!.calls, 3);
  assert.equal(aggregate.compactionSummary!.triggers, 2);
  assert.equal(aggregate.compactionSummary!.degraded, 1);
  assert.equal(aggregate.compactionSummary!.elapsedMs.mean, 4);
  assert.ok(!serializeAggregate(aggregate).includes('Synthetic event text'));
  assert.ok(!('usage' in aggregate) && !('compactions' in aggregate));
  assert.ok(source.snapshots[0]!.mood.felt);
});

test('compacting timing evidence preserves nearest-rank summaries and rejects oversized result files', () => {
  const output = compactEvidence({ micro: { p50: 2, p95: 9, samples: [9, 1, 2] } }) as any;
  assert.equal(output.micro.p50, 2);
  assert.equal(output.micro.p95, 9);
  assert.equal(output.micro.sampleSummary.n, 3);
  assert.equal(output.micro.sampleSummary.p50, 2);
  assert.equal(output.micro.sampleSummary.max, 9);
  assert.ok(!('samples' in output.micro));
  assert.throws(() => serializeAggregate({ payload: 'x'.repeat(1000000) }), /aggregate_result_exceeds_one_megabyte/);
  assert.equal(aggregateSoak({ snapshots: [], usage: [] }).compactionSummary, null);
});
