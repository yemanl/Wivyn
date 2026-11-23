import assert from 'node:assert/strict';
import test from 'node:test';
import { threeWayMerge } from './merge.js';
import {
  diffProjectManifests,
  type ProjectManifest,
  remapHostPathToWorkspace,
} from './stage-sync.js';

const DEFAULT_SEED = Number(process.env.WIVYN_PROP_SEED ?? 20261122);

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function makeDocLines(rng: () => number, count: number, tag: string): string[] {
  return Array.from({ length: count }, (_, idx) => `${tag}-line-${idx}-${Math.floor(rng() * 1000)}\n`);
}

test('property: threeWayMerge satisfies identity and idempotence over seeded documents', () => {
  const seed = DEFAULT_SEED;
  const rng = mulberry32(seed);

  for (let trial = 0; trial < 150; trial++) {
    const baseLines = makeDocLines(rng, randomInt(rng, 0, 25), `b${trial}`);
    const base = baseLines.join('');

    const mutate = (tag: string): string => {
      const copy = [...baseLines];
      const ops = randomInt(rng, 0, 4);
      for (let op = 0; op < ops; op++) {
        const pos = randomInt(rng, 0, copy.length);
        const del = randomInt(rng, 0, Math.min(3, copy.length - pos));
        const ins = makeDocLines(rng, randomInt(rng, 0, 3), `${tag}-${op}`);
        copy.splice(pos, del, ...ins);
      }
      return copy.join('');
    };

    const a = mutate('A');
    const b = mutate('B');

    const idRight = threeWayMerge(base, a, base, 'A', 'base');
    assert.deepEqual(idRight, { ok: true, merged: a }, `seed=${seed} trial=${trial} identity right`);

    const idLeft = threeWayMerge(base, base, b, 'base', 'B');
    assert.deepEqual(idLeft, { ok: true, merged: b }, `seed=${seed} trial=${trial} identity left`);

    const idem = threeWayMerge(base, a, a, 'A1', 'A2');
    assert.deepEqual(idem, { ok: true, merged: a }, `seed=${seed} trial=${trial} idempotence`);
  }
});

test('property: threeWayMerge commutes and succeeds on disjoint hunks', () => {
  const seed = DEFAULT_SEED + 1;
  const rng = mulberry32(seed);

  for (let trial = 0; trial < 150; trial++) {
    const total = randomInt(rng, 10, 32);
    const baseLines = makeDocLines(rng, total, `base-${trial}`);
    const base = baseLines.join('');

    // Partition line space with a guaranteed untouched anchor line between region A and region B.
    const split = randomInt(rng, 3, total - 4);
    const aStart = randomInt(rng, 0, split - 2);
    const aEnd = randomInt(rng, aStart + 1, split - 1);
    const bStart = randomInt(rng, split + 1, total - 2);
    const bEnd = randomInt(rng, bStart + 1, total - 1);

    const aInsert = makeDocLines(rng, randomInt(rng, 0, 4), `A-${trial}`);
    const bInsert = makeDocLines(rng, randomInt(rng, 0, 4), `B-${trial}`);

    const aDoc = [...baseLines.slice(0, aStart), ...aInsert, ...baseLines.slice(aEnd)].join('');
    const bDoc = [...baseLines.slice(0, bStart), ...bInsert, ...baseLines.slice(bEnd)].join('');
    const expected = [
      ...baseLines.slice(0, aStart),
      ...aInsert,
      ...baseLines.slice(aEnd, bStart),
      ...bInsert,
      ...baseLines.slice(bEnd),
    ].join('');

    const ab = threeWayMerge(base, aDoc, bDoc, 'agent-a', 'agent-b');
    const ba = threeWayMerge(base, bDoc, aDoc, 'agent-b', 'agent-a');

    assert.equal(ab.ok, true, `seed=${seed} trial=${trial} AB must merge cleanly`);
    assert.equal(ba.ok, true, `seed=${seed} trial=${trial} BA must merge cleanly`);
    if (ab.ok && ba.ok) {
      assert.equal(ab.merged, expected, `seed=${seed} trial=${trial} AB matches combined edits`);
      assert.equal(ba.merged, ab.merged, `seed=${seed} trial=${trial} merge is commutative`);
    }
  }
});

test('property: threeWayMerge reports conflicts on divergent overlapping edits', () => {
  const seed = DEFAULT_SEED + 2;
  const rng = mulberry32(seed);

  for (let trial = 0; trial < 100; trial++) {
    const total = randomInt(rng, 6, 20);
    const baseLines = makeDocLines(rng, total, `base-${trial}`);
    const base = baseLines.join('');

    const start = randomInt(rng, 1, total - 3);
    const end = randomInt(rng, start + 1, Math.min(total - 1, start + 3));

    const aDoc = [
      ...baseLines.slice(0, start),
      `variant-A-${trial}\n`,
      ...baseLines.slice(end),
    ].join('');
    const bDoc = [
      ...baseLines.slice(0, start),
      `variant-B-${trial}\n`,
      ...baseLines.slice(end),
    ].join('');

    const res = threeWayMerge(base, aDoc, bDoc, 'left-agent', 'right-agent');
    assert.equal(res.ok, false, `seed=${seed} trial=${trial} divergent overlap must conflict`);
    if (!res.ok) {
      assert.ok(
        res.conflictPreview.includes('<<<<<<< left-agent')
          && res.conflictPreview.includes('=======')
          && res.conflictPreview.includes('>>>>>>> right-agent'),
        `seed=${seed} trial=${trial} conflict markers present`,
      );
    }
  }
});

test('property: diffProjectManifests and remapHostPathToWorkspace preserve state-machine invariants', () => {
  const seed = DEFAULT_SEED + 3;
  const rng = mulberry32(seed);
  const paths = Array.from({ length: 16 }, (_, i) => `dir${i % 4}/file-${i}.ts`);

  let prev: ProjectManifest = {};
  for (let step = 0; step < 100; step++) {
    const next: ProjectManifest = { ...prev };
    const mutations = randomInt(rng, 1, 5);
    for (let m = 0; m < mutations; m++) {
      const rel = paths[randomInt(rng, 0, paths.length - 1)]!;
      const action = randomInt(rng, 0, 2);
      if (action === 0) {
        delete next[rel];
      } else {
        next[rel] = {
          size: randomInt(rng, 0, 10_000),
          mtimeMs: randomInt(rng, 1_700_000_000_000, 1_700_000_100_000),
          mode: rng() < 0.8 ? 0o644 : 0o755,
        };
      }
    }

    const diff = diffProjectManifests(prev, next);
    const addedSet = new Set(diff.addedOrModified.map(entry => entry.relPath));
    const removedSet = new Set(diff.removed);

    // Disjointness between addedOrModified and removed.
    for (const rel of removedSet) {
      assert.equal(addedSet.has(rel), false, `seed=${seed} step=${step} disjoint diff for ${rel}`);
    }

    // Applying the diff onto prev reproduces next's exact key set and changed metadata.
    const reconstructed: ProjectManifest = { ...prev };
    for (const rel of diff.removed) delete reconstructed[rel];
    for (const entry of diff.addedOrModified) reconstructed[entry.relPath] = next[entry.relPath]!;
    assert.deepEqual(reconstructed, next, `seed=${seed} step=${step} diff reconstructs next manifest`);

    // Self-diff is always empty.
    const selfDiff = diffProjectManifests(next, next);
    assert.deepEqual(selfDiff, { addedOrModified: [], removed: [] }, `seed=${seed} step=${step} self-diff`);

    // Host path remapping never escapes mountPath for paths under projectCwd.
    const rel = paths[randomInt(rng, 0, paths.length - 1)]!;
    const hostVariant = rng() < 0.5 ? `/private/tmp/proj/${rel}` : `/tmp/proj/${rel}`;
    const mapped = remapHostPathToWorkspace(hostVariant, '/tmp/proj', '/private/tmp/wivyn-lfs/ws-1');
    assert.equal(
      mapped,
      `/private/tmp/wivyn-lfs/ws-1/${rel}`,
      `seed=${seed} step=${step} host path remapped inside mount`,
    );

    prev = next;
  }
});
