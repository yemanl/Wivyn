import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCore } from '../testing/core.js';

test('mind reads are served and removed methods stay absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-contracts-'));
  const core = await openCore(root);
  try {
    await assert.rejects(core.host.call({module:'memory',method:'files',input:{}}),/unknown_method/);
    await assert.rejects(core.host.call({module:'memory',method:'search',input:{query:'synthetic'}}),/unknown_method/);
    await assert.rejects(core.host.call({module:'desktop',method:'chooseDirectory',input:{}}),/unknown_module/);
    await assert.rejects(core.host.call({module:'pins',method:'reorder',input:{expectedRevision:0,conversationIds:[]}}),/unknown_method/);
    assert.equal((await core.pulse.status({})).state,'awake');
    assert.equal((await core.self.portrait({})).narrative,'');
    assert.deepEqual(await core.memory.records({}),{records:[],next:null});
    await assert.rejects(core.host.call({module:'memory',method:'nodes',input:{}}),/unknown_method/);
    assert.deepEqual(await core.emotion.concerns({}),{concerns:[],next:null});
    await assert.rejects(core.host.call({ module: 'emotion', method: 'status', input: {} }), /unknown_method/);
    await assert.rejects(core.host.call({module:'self',method:'status',input:{}}),/unknown_method/);
  } finally { await core.close(); await rm(root, { recursive: true, force: true }); }
});
