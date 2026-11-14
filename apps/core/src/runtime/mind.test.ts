import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openCore } from '../testing/core.js';

test('mind contracts add no runtime modules or served methods before implementation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-contracts-'));
  const core = await openCore(root);
  try {
    await core.memory.search({query:'synthetic'});
    await assert.rejects(core.host.call({module:'memory',method:'files',input:{}}),/unknown_method/);
    await assert.rejects(core.host.call({ module: 'pulse', method: 'status', input: {} }), /unknown_method/);
    await assert.rejects(core.memory.nodes({}), /unknown_method/);
    await assert.rejects(core.host.call({ module: 'emotion', method: 'status', input: {} }), /unknown_method/);
    for (const module of ['self']) {
      await assert.rejects(core.host.call({ module, method: 'status', input: {} }), /unknown_module/);
    }
  } finally { await core.close(); await rm(root, { recursive: true, force: true }); }
});
