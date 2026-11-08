import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, errorCode, graft } from '@wivyn/accord';
import { defineVine, method, z } from '@wivyn/vine';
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

/** A Vine that drafts Skills through Graft's api, as Vesper does. */
const drafter = defineVine(ctx => ({
  name: 'drafter',
  description: 'Drafts Skills for the test.',
  requires: ['graft'],
  methods: {
    draft: method(z.strictObject({ name: z.string(), description: z.string(), instructions: z.string(), origin: z.string() }), z.null(), async input => {
      await ctx.use('graft').draft(input);
      return null;
    }),
  },
}));

test('a Vine drafts a valid Skill marked with its origin, improves its own, and never replaces anyone else\'s', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-skill-drafts-'));
  const home = join(root, 'home');
  const host = await openTrellis({ home, dataDirectory: join(root, 'data'), vines: [graftVine, drafter], userVines: false });
  const skills = createClient(graft, () => ({ call: (vine, method, input) => host.call({ vine, method, input }), on: () => () => {} }));
  const draft = (input: { name: string; description: string; instructions: string; origin: string }) => host.call({ vine: 'drafter', method: 'draft', input });
  try {
    await draft({ name: 'release', description: 'Release: verify,\n then tag.', instructions: '1. Verify.\n', origin: 'vesper' });
    const path = join(home, 'skills', 'release', 'SKILL.md');
    assert.equal(await readFile(path, 'utf8'), '---\nname: release\ndescription: "Release: verify, then tag."\norigin: vesper\n---\n1. Verify.\n');
    assert.deepEqual(await skills.list({}), [{ name: 'release', description: 'Release: verify, then tag.', origin: 'vesper', path, scope: 'global' }]);
    await draft({ name: 'release', description: 'Release: verify, tag and push.', instructions: '1. Verify.\n2. Push.', origin: 'vesper' });
    assert.equal((await skills.read({ name: 'release' })).instructions, '1. Verify.\n2. Push.\n', 'its own Skill is improved');

    await mkdir(join(home, 'skills', 'mine'));
    await writeFile(join(home, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: The owner\'s\n---\nMINE');
    await mkdir(join(home, 'skills', 'broken'));
    for (const [name, origin, code] of [['mine', 'vesper', 'skill_exists'], ['broken', 'vesper', 'skill_exists'], ['release', 'other', 'skill_exists'], ['Bad Name', 'vesper', 'invalid_metadata'], ['fine', 'Not An Origin', 'invalid_metadata']] as const) {
      await assert.rejects(draft({ name, description: 'x', instructions: 'y', origin }), error => errorCode(error) === code, `${name} from ${origin}`);
    }
    assert.equal((await skills.read({ name: 'mine' })).instructions, 'MINE');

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
    const impeccableSkill = await skills.read({ name: 'impeccable' });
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

    const projectSkills = await skills.list({ cwd: projectDir });
    const matched = projectSkills.find(s => s.name === 'impeccable');
    assert.ok(matched);
    assert.equal(matched?.description, 'Project-specific customized design skill.');
    assert.equal(matched?.scope, 'project');

    const projectSkill = await skills.read({ name: 'impeccable', cwd: projectDir });
    assert.equal(projectSkill.instructions, 'PROJECT INSTRUCTIONS');
    assert.equal(projectSkill.scope, 'project');
  } finally { await host.close(); await rm(root, { recursive: true, force: true }); }
});
