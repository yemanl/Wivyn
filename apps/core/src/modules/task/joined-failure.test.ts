import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '../../runtime/module.js';
import { until } from '../../testing/core.js';
import { blockedChild } from './turn-fixture.js';

for (const cancelAll of [false, true]) {
  test(`failure retains placed steers and passive writes across lost ACKs, cancel all = ${cancelAll}`, async t => {
    const f = await blockedChild(t, true);
    const handle = await f.ctx().use('conversations').resolve(f.child);
    const write = await f.follow();
    await handle.submit(
      {
        type: 'write',
        requestId: write.requestId,
        entry: {
          kind: 'test',
          data: {},
          model: [{ role: 'user', content: write.content, timestamp: Date.now() }],
        },
      },
      context,
    );
    const b = await f.follow();
    const steer = await handle.submit(
      { type: 'input', content: b.content, requestId: b.requestId, whenBusy: 'steer' },
      context,
    );
    const c = await f.follow();
    const api = f.ctx().use('conversations');
    const turns = api.turns.bind(api);
    assert.equal((await turns(f.owner)).find(row => row.requestId === f.initial)?.status, 'cancelled');
    if (cancelAll)
      t.mock.method(api, 'turns', async (id: string) =>
        (await turns(id)).map(row => (id === f.owner ? { ...row, status: 'cancelled' } : row)),
      );
    const lookup = api.submission.bind(api);
    let faults = 0;
    t.mock.method(api, 'submission', async (id: string, request: string) => {
      if (request === b.requestId && (++faults === 1 || !cancelAll)) throw new Error('lookup unavailable');
      return lookup(id, request);
    });
    f.finish(true);
    await until(() => faults > 0);
    const status = await steer.status(context);
    assert.equal(status.status, 'unanswered');
    assert.ok(status.entry !== undefined);
    if (!cancelAll) {
      assert.equal(f.agent().status, 'running');
      await f.close();
      await f.reopen();
    }
    await until(() => f.agent().status === 'errored', 'expected failure');
    if (cancelAll) assert.ok(faults >= 2);
    const rows = f.db.prepare("SELECT * FROM subagent_mailbox WHERE kind='FINAL_ANSWER'").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.origin_request_id, b.origin);
    assert.deepEqual(JSON.parse(String(rows[0]!.provenance_json)).originRequestIds, [
      f.initial,
      write.origin,
      b.origin,
    ]);
    const state = (id: string) =>
      f.db.prepare('SELECT status FROM subagent_submissions WHERE submission_id=?').get(id)?.status;
    assert.equal(state(write.requestId), 'completed');
    assert.equal(state(b.requestId), 'failed');
    assert.equal(state(c.requestId), 'aborted');
    await until(() => f.agent().reportedAt !== null);
    if (!cancelAll) await until(() => f.reports.length > 0);
    await f.close();
    await f.reopen();
    await f.send('owner after restart');
    assert.equal(f.reports.length, cancelAll ? 0 : 1);
  });
}
