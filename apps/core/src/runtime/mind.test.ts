import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCore } from '../testing/core.js';

test('implemented mind reads coexist with unserved later contracts and removed file methods stay absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-contracts-'));
  const core = await openCore(root);
  try {
    await core.memory.search({query:'synthetic'});
    await assert.rejects(core.host.call({module:'memory',method:'files',input:{}}),/unknown_method/);
    assert.equal((await core.pulse.status({})).state,'awake');
    assert.equal((await core.self.portrait({})).narrative,'');
    assert.deepEqual(await core.memory.nodes({}),{nodes:[],next:null});
    assert.deepEqual(await core.emotion.concerns({}),{concerns:[],next:null});
    await assert.rejects(core.host.call({ module: 'emotion', method: 'status', input: {} }), /unknown_method/);
    await assert.rejects(core.host.call({module:'self',method:'status',input:{}}),/unknown_method/);
  } finally { await core.close(); await rm(root, { recursive: true, force: true }); }
});
