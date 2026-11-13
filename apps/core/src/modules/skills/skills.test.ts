import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, errorCode, skills } from '@wivyn/protocol';
import { defineModule, method, z } from '../../runtime/module.js';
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

/** A Module that drafts Skills through Skills's api, as Vesper does. */
const drafter = defineModule(ctx => ({
  name: 'drafter',
  description: 'Drafts Skills for the test.',
  requires: ['skills'],
  methods: {
    draft: method(z.strictObject({ name: z.string(), description: z.string(), instructions: z.string(), origin: z.string() }), z.null(), async input => {
      await ctx.use('skills').draft(input);
      return null;
    }),
  },
}));

test('a module drafts a valid Skill marked with its origin, improves its own, and never replaces anyone else\'s', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-skill-drafts-'));
  const home = join(root, 'home');
  const host = await openRuntime({ home, dataDirectory: join(root, 'data'), modules: [skillsModule, drafter] });
  const client = createClient(skills, () => ({ call: (module, method, input) => host.call({ module, method, input }), on: () => () => {} }));
  const draft = (input: { name: string; description: string; instructions: string; origin: string }) => host.call({ module: 'drafter', method: 'draft', input });
  try {
    await draft({ name: 'release', description: 'Release: verify,\n then tag.', instructions: '1. Verify.\n', origin: 'vesper' });
    const path = join(home, 'skills', 'release', 'SKILL.md');
    assert.equal(await readFile(path, 'utf8'), '---\nname: release\ndescription: "Release: verify, then tag."\norigin: vesper\n---\n1. Verify.\n');
    assert.deepEqual(await client.list({}), [{ name: 'release', description: 'Release: verify, then tag.', origin: 'vesper', path, scope: 'global' }]);
    await draft({ name: 'release', description: 'Release: verify, tag and push.', instructions: '1. Verify.\n2. Push.', origin: 'vesper' });
    assert.equal((await client.read({ name: 'release' })).instructions, '1. Verify.\n2. Push.\n', 'its own Skill is improved');

    await mkdir(join(home, 'skills', 'mine'));
    await writeFile(join(home, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: The owner\'s\n---\nMINE');
    await mkdir(join(home, 'skills', 'broken'));
    for (const [name, origin, code] of [['mine', 'vesper', 'skill_exists'], ['broken', 'vesper', 'skill_exists'], ['release', 'other', 'skill_exists'], ['Bad Name', 'vesper', 'invalid_metadata'], ['fine', 'Not An Origin', 'invalid_metadata']] as const) {
      await assert.rejects(draft({ name, description: 'x', instructions: 'y', origin }), error => errorCode(error) === code, `${name} from ${origin}`);
    }
    assert.equal((await client.read({ name: 'mine' })).instructions, 'MINE');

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

test('Nightly home does not scan sibling ~/.agents/skills and refuses symlinked Skills', async () => {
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
    assert.deepEqual(await client.list({}), [], 'neither sibling ~/.agents/skills nor symlinked skill folders are listed');
    await assert.rejects(client.read({ name: 'shared-host-skill' }), error => errorCode(error) === 'unknown_skill');
    await assert.rejects(client.read({ name: 'stable-only' }), error => errorCode(error) === 'unknown_skill');
  } finally {
    await host.close();
    await rm(userHome, { recursive: true, force: true });
  }
});
