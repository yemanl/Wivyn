import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonical, openMindStore } from '../../runtime/mind-store.js';
import { emotionParameters, checkParameters } from './dynamics.js';
import { openEmotionStore } from './store.js';
import { mindLog, LOG_SCHEMA } from '../pulse/log.js';
import type { Ord, ChangesetRecord } from '../../runtime/mind.js';

test('emotion random appraisals remain bounded, decay to the blank baseline, and reject hard limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-emotion-random-'));
  let now = 1000;
  const store = await openEmotionStore(root, () => now);
  try {
    let seed = 144;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const ord = () => Math.floor(random() * 5 - 2) as Ord;
    for (let i = 1; i <= 1000; i++) {
      now += Math.floor(random() * 3600000);
      const from = store.resonate(
        [{ valence: random() * 2 - 1, arousal: random() * 2 - 1, dominance: 0, weight: 1 }],
        now,
      );
      const ops = store.appraise(
        {
          turn: { conversationId: 'synthetic', requestId: String(i) },
          novelty: ord(),
          agency: ord(),
          relational: ord(),
          drives: { competence: ord(), coherence: ord(), connection: ord(), autonomy: ord() },
          felt: 'Synthetic appraisal',
          from,
        },
        now,
      );
      const record: ChangesetRecord = {
        id: String(i),
        seq: i,
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Random fixture',
        ops,
        rejected: [],
        createdAt: now,
        prevHash: new Uint8Array(),
        hash: new Uint8Array(),
      };
      store.participant.apply(record);
      const mood = store.moodAt(now);
      for (const dimension of ['valence', 'arousal', 'dominance'] as const)
        assert.ok(Number.isFinite(mood[dimension]) && Math.abs(mood[dimension]) <= 1);
    }
    const late = store.moodAt(now + 365 * 86400000);
    assert.ok(
      Math.abs(late.valence) < 1e-10 && Math.abs(late.arousal) < 1e-10 && Math.abs(late.dominance) < 1e-10,
    );
    for (const key of ['resonance', 'kv', 'ka', 'kd'] as const)
      assert.throws(() => checkParameters({ ...emotionParameters, [key]: 1 }), /parameter_limit/);
    assert.throws(() => checkParameters({ ...emotionParameters, resonance: NaN }), /parameter_limit/);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('praise habituates, concerns surface and resolve, and changesets restore their exact before state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-emotion-'));
  let now = 1000;
  const store = await openEmotionStore(root, () => now);
  const db = await openMindStore(join(root, 'pulse.sqlite'), [LOG_SCHEMA]);
  const log = mindLog(
    db,
    () => [store.participant],
    () => now,
  );
  try {
    const mood = store.moodAt(now);
    assert.deepEqual(mood, { valence: 0, arousal: 0, dominance: 0, felt: null, at: now });
    const deltas: number[] = [];
    for (let i = 0; i < 4; i++) {
      const from = store.moodAt(now);
      const ops = store.appraise(
        {
          turn: { conversationId: 'synthetic', requestId: String(i) },
          novelty: 0,
          agency: 0,
          relational: 2,
          drives: { competence: 1, coherence: 1, connection: 1, autonomy: 1 },
          felt: 'A recorded event',
          from,
        },
        now,
      );
      const before = canonical(store.db.prepare('SELECT * FROM mood').all());
      const commit = log.commit({ origin: 'owner', kind: 'owner_revise', summary: 'Praise fixture', ops });
      assert.deepEqual(commit.rejected, []);
      deltas.push(store.moodAt(now).valence - from.valence);
      if (i === 3) {
        assert.deepEqual(log.revert(commit.changesetId).skipped, []);
        assert.equal(canonical(store.db.prepare('SELECT * FROM mood').all()), before);
      }
      now++;
    }
    assert.ok(deltas.every((value, i) => i === 0 || value < deltas[i - 1]!));
    const opened = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Open concern',
      ops: [
        store.concern(
          {
            id: 'one',
            summary: 'Synthetic pending question',
            whenToSurface: 'testing',
            horizonAt: now + 100,
            status: 'open',
          },
          now,
        ),
      ],
    });
    assert.equal(store.dueConcerns(now, 'unrelated').length, 0);
    assert.equal(store.dueConcerns(now, 'testing').length, 1);
    assert.equal(store.dueConcerns(now + 100, 'unrelated').length, 1);
    assert.equal(store.pressure(now), 0.5);
    const resolved = log.commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Resolve',
      ops: [store.concern({ id: 'one', status: 'resolved' }, now)],
    });
    assert.equal(store.pressure(now), 0);
    assert.deepEqual(log.revert(resolved.changesetId).skipped, []);
    assert.equal(store.pressure(now), 0.5);
    assert.throws(() => store.concern({ id: 'new', status: 'resolved' }, now), /must_open/);
    assert.ok(log.revert(opened.changesetId).skipped.length > 0);
    const snapshot = canonical(store.db.prepare('SELECT * FROM mood').all());
    store.resonate([{ valence: -1, arousal: 1, dominance: 0, weight: 1 }], now);
    assert.equal(canonical(store.db.prepare('SELECT * FROM mood').all()), snapshot, 'resonance is read-only');
  } finally {
    db.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
