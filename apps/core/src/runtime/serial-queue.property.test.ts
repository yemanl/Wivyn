import assert from 'node:assert/strict';
import test from 'node:test';
import { createSerialQueue } from './serial-queue.js';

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

test('property: createSerialQueue preserves mutual exclusion, FIFO order, and error isolation', async () => {
  const seed = DEFAULT_SEED + 10;
  const rng = mulberry32(seed);
  const enqueue = createSerialQueue();

  let inFlight = 0;
  let maxInFlight = 0;
  const startedOrder: number[] = [];
  const finishedOrder: number[] = [];

  const totalTasks = 50;
  const shouldFail: boolean[] = Array.from({ length: totalTasks }, () => rng() < 0.3);
  const delays: number[] = Array.from({ length: totalTasks }, () => Math.floor(rng() * 4));

  const settled = await Promise.allSettled(
    Array.from({ length: totalTasks }, (_, id) =>
      enqueue(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        startedOrder.push(id);
        await new Promise(resolve => setTimeout(resolve, delays[id]));
        inFlight -= 1;
        finishedOrder.push(id);
        if (shouldFail[id]) {
          throw new Error(`planned-failure-${id}`);
        }
        return id * 10;
      }),
    ),
  );

  assert.equal(maxInFlight, 1, `seed=${seed} mutual exclusion violated (maxInFlight=${maxInFlight})`);
  const expectedOrder = Array.from({ length: totalTasks }, (_, i) => i);
  assert.deepEqual(startedOrder, expectedOrder, `seed=${seed} FIFO start order`);
  assert.deepEqual(finishedOrder, expectedOrder, `seed=${seed} FIFO finish order`);

  for (let id = 0; id < totalTasks; id++) {
    const outcome = settled[id]!;
    if (shouldFail[id]) {
      assert.equal(outcome.status, 'rejected', `seed=${seed} task ${id} should reject`);
    } else {
      assert.deepEqual(outcome, { status: 'fulfilled', value: id * 10 }, `seed=${seed} task ${id} value`);
    }
  }
});
