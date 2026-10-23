import assert from 'node:assert/strict';
import test from 'node:test';
import { withRetryIdentity } from './retry-identity';

test('a retry after a failed create reuses the id; a new create after success does not', async () => {
  const seen: string[] = [];
  let fail = true;
  let n = 0;
  const create = withRetryIdentity(async id => {
    seen.push(id);
    if (fail) throw new Error('runtime_unavailable');
    return id;
  }, () => `id-${++n}`);

  await assert.rejects(create());
  fail = false;
  await create();
  await create();
  assert.deepEqual(seen, ['id-1', 'id-1', 'id-2']);
});
