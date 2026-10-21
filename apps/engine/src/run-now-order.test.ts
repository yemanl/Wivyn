import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunNowArrivalOrder } from './run-now-order.js';
test('worker receipt ordering prevents comparison overtaking a mutation held before async authorization, even after caller timeout', async () => {
  const order = createRunNowArrivalOrder(); let release!: () => void; let accepted = false, compared = false;
  const mutation = order('A', async () => { await new Promise<void>(r => { release = r; }); accepted = true; });
  await new Promise(r => setImmediate(r));
  const timeout = await Promise.race([mutation.then(() => 'ack'), Promise.resolve('timeout')]); assert.equal(timeout, 'timeout');
  const comparison = order('A', async () => { compared = true; assert.equal(accepted, true); });
  let independent = false; await order('B', async () => { independent = true; });
  assert.equal(independent, true); assert.equal(compared, false); release(); await mutation; await comparison;
});
