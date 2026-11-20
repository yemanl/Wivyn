import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, errorCode, skills } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import skillsModule from './index.js';

test('Skills discovers file edits immediately and reads instructions only on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-file-skills-'));
  const home = join(root, 'home');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [skillsModule] });
  const client = createClient(skills, () => ({ call: (module, method, input) => host.call({ module, method, input }), on: () => () => {} }));
  try {
    const folder = join(home, 'skills', 'example'); await mkdir(folder);
    const path = join(folder, 'SKILL.md');
    await writeFile(path, '---\nname: example\ndescription: Example workflow\n---\nFIRST INSTRUCTIONS');
    const listed = await client.list({});
    assert.equal(listed[0]?.name, 'example'); assert.equal(JSON.stringify(listed).includes('FIRST INSTRUCTIONS'), false);
    assert.equal((await client.read({ name: 'example' })).instructions, 'FIRST INSTRUCTIONS');
    await writeFile(path, '---\nname: example\ndescription: Updated workflow\n---\nSECOND INSTRUCTIONS');
    assert.equal((await client.list({}))[0]?.description, 'Updated workflow');
    assert.equal((await client.read({ name: 'example' })).instructions, 'SECOND INSTRUCTIONS');
    await assert.rejects(client.read({ name: '../config' }), error => errorCode(error) === 'invalid_input');
    await assert.rejects(client.read({ name: 'missing' }), error => errorCode(error) === 'unknown_skill');
    await rm(folder, { recursive: true }); assert.deepEqual(await client.list({}), []);
  } finally { await host.close(); await rm(root, { recursive: true, force: true }); }
});

test('standard Skill metadata and project overrides remain readable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-skill-metadata-'));
  const home = join(root, 'home');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [skillsModule] });
  const client = createClient(skills, () => ({ call: (module, method, input) => host.call({ module, method, input }), on: () => () => {} }));
  try {
    // Standard Agent Skills frontmatter (with version, allowed-tools, license, extra fields, commands)
    const standardSkillDir = join(home, 'skills', 'impeccable');
    await mkdir(standardSkillDir);
    await writeFile(join(standardSkillDir, 'SKILL.md'), `---
name: impeccable
description: "Design and polish front-end interfaces."
version: 4.8.1
license: Apache 2.0
allowed-tools:
  - Bash(npx impeccable *)
  - Bash(.pi/skills/impeccable/scripts/impeccable *)
---
## Commands

| Command | Category | Description |
|---|---|---|
| \`init\` | Build | Setup project |
| \`critique [target]\` | Evaluate | UX review |
| \`polish [target]\` | Refine | Final pass |

IMPECCABLE INSTRUCTIONS`);
    const impeccableSkill = await client.read({ name: 'impeccable' });
    assert.equal(impeccableSkill.name, 'impeccable');
    assert.equal(impeccableSkill.description, 'Design and polish front-end interfaces.');
    assert.equal(impeccableSkill.instructions, `## Commands

| Command | Category | Description |
|---|---|---|
| \`init\` | Build | Setup project |
| \`critique [target]\` | Evaluate | UX review |
| \`polish [target]\` | Refine | Final pass |

IMPECCABLE INSTRUCTIONS`);
    assert.deepEqual(impeccableSkill.commands, ['init', 'critique', 'polish']);

    // Project-level skills discovery and override
    const projectDir = join(root, 'workspace');
    const projectSkillDir = join(projectDir, '.agents', 'skills', 'impeccable');
    await mkdir(projectSkillDir, { recursive: true });
    await writeFile(join(projectSkillDir, 'SKILL.md'), `---
name: impeccable
description: "Project-specific customized design skill."
---
PROJECT INSTRUCTIONS`);

    const projectSkills = await client.list({ cwd: projectDir });
    const matched = projectSkills.find(s => s.name === 'impeccable');
    assert.ok(matched);
    assert.equal(matched?.description, 'Project-specific customized design skill.');
    assert.equal(matched?.scope, 'project');

    const projectSkill = await client.read({ name: 'impeccable', cwd: projectDir });
    assert.equal(projectSkill.instructions, 'PROJECT INSTRUCTIONS');
    assert.equal(projectSkill.scope, 'project');
  } finally { await host.close(); await rm(root, { recursive: true, force: true }); }
});

test('Nightly home does not scan sibling ~/.agents/skills while allowing explicit symlinked Skills', async () => {
  const userHome = await mkdtemp(join(tmpdir(), 'wivyn-skills-isolation-'));
  const nightlyHome = join(userHome, '.wivyn-nightly');
  const nightlyData = join(userHome, 'data-nightly');
  const sharedAgentsSkill = join(userHome, '.agents', 'skills', 'shared-host-skill');
  const stableSkill = join(userHome, '.wivyn', 'skills', 'stable-only');
  await mkdir(sharedAgentsSkill, { recursive: true });
  await mkdir(stableSkill, { recursive: true });
  await writeFile(join(sharedAgentsSkill, 'SKILL.md'), '---\nname: shared-host-skill\ndescription: Host skill\n---\nHOST');
  await writeFile(join(stableSkill, 'SKILL.md'), '---\nname: stable-only\ndescription: Stable skill\n---\nSTABLE');

  const host = await openRuntime({ home: nightlyHome, dataDirectory: nightlyData, channel: 'nightly', userHome, modules: [skillsModule] });
  const client = createClient(skills, () => ({ call: (module, method, input) => host.call({ module, method, input }), on: () => () => {} }));
  try {
    await symlink(stableSkill, join(nightlyHome, 'skills', 'stable-only'));
    const listed = await client.list({});
    assert.deepEqual(listed.map(skill => skill.name), ['stable-only'], 'sibling ~/.agents/skills is not scanned, while explicit symlinked skill folders are listed');
    await assert.rejects(client.read({ name: 'shared-host-skill' }), error => errorCode(error) === 'unknown_skill');
    assert.equal((await client.read({ name: 'stable-only' })).instructions, 'STABLE');
  } finally {
    await host.close();
    await rm(userHome, { recursive: true, force: true });
  }
});
