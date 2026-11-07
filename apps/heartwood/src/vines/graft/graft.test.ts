import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, errorCode, graft } from '@wivyn/accord';
import { openTrellis } from '../../trellis/trellis.js';
import graftVine from './index.js';

test('Graft discovers file edits immediately and reads instructions only on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-file-skills-'));
  const home = join(root, 'home');
  const host = await openTrellis({ home, dataDirectory: join(root, 'data'), vines: [graftVine], userVines: false });
  const skills = createClient(graft, () => ({ call: (vine, method, input) => host.call({ vine, method, input }), on: () => () => {} }));
  try {
    const folder = join(home, 'skills', 'example'); await mkdir(folder);
    const path = join(folder, 'SKILL.md');
    await writeFile(path, '---\nname: example\ndescription: Example workflow\n---\nFIRST INSTRUCTIONS');
    const listed = await skills.list({});
    assert.equal(listed[0]?.name, 'example'); assert.equal(JSON.stringify(listed).includes('FIRST INSTRUCTIONS'), false);
    assert.equal((await skills.read({ name: 'example' })).instructions, 'FIRST INSTRUCTIONS');
    await writeFile(path, '---\nname: example\ndescription: Updated workflow\n---\nSECOND INSTRUCTIONS');
    assert.equal((await skills.list({}))[0]?.description, 'Updated workflow');
    assert.equal((await skills.read({ name: 'example' })).instructions, 'SECOND INSTRUCTIONS');
    await assert.rejects(skills.read({ name: '../config' }), error => errorCode(error) === 'invalid_input');
    await assert.rejects(skills.read({ name: 'missing' }), error => errorCode(error) === 'unknown_skill');
    await rm(folder, { recursive: true }); assert.deepEqual(await skills.list({}), []);
  } finally { await host.close(); await rm(root, { recursive: true, force: true }); }
});
