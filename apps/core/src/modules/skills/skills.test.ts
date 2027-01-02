import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClient, errorCode, skills } from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import skillsModule, {
  formatSkillsPromptSection,
  MAX_SKILL_DESCRIPTION_CHARS,
} from './index.js';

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

test('global ~/.agents/skills loads inside project cwd with global scope and follows precedence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-global-agents-skills-'));
  const fakeUserHome = join(root, 'user-home');
  const wivynHome = join(fakeUserHome, '.wivyn');
  const dataDirectory = join(root, 'data');
  const projectDir = join(root, 'project');

  const writeSkill = async (baseDir: string, name: string, description: string, body: string) => {
    const dir = join(baseDir, name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
  };

  // Seed all 4 tiers in reverse order to verify full precedence:
  // 1. <cwd>/.agents/skills (project)
  // 2. <cwd>/.wivyn/skills (project)
  // 3. <home>/skills (global)
  // 4. <userHome>/.agents/skills (global)
  const globalAgentsDir = join(fakeUserHome, '.agents', 'skills');
  const homeSkillsDir = join(wivynHome, 'skills');
  const projectWivynDir = join(projectDir, '.wivyn', 'skills');
  const projectAgentsDir = join(projectDir, '.agents', 'skills');

  await writeSkill(globalAgentsDir, 'global-only', 'From global ~/.agents/skills', 'GLOBAL_AGENTS_ONLY');
  await writeSkill(globalAgentsDir, 'home-wins', 'From global ~/.agents/skills', 'GLOBAL_AGENTS_LOST_TO_HOME');
  await writeSkill(globalAgentsDir, 'proj-wivyn-wins', 'From global ~/.agents/skills', 'GLOBAL_AGENTS_LOST_TO_PROJ_WIVYN');
  await writeSkill(globalAgentsDir, 'proj-agents-wins', 'From global ~/.agents/skills', 'GLOBAL_AGENTS_LOST_TO_PROJ_AGENTS');

  await writeSkill(homeSkillsDir, 'home-wins', 'From ~/.wivyn/skills', 'HOME_WINS');
  await writeSkill(homeSkillsDir, 'proj-wivyn-wins', 'From ~/.wivyn/skills', 'HOME_LOST_TO_PROJ_WIVYN');
  await writeSkill(homeSkillsDir, 'proj-agents-wins', 'From ~/.wivyn/skills', 'HOME_LOST_TO_PROJ_AGENTS');

  await writeSkill(projectWivynDir, 'proj-wivyn-wins', 'From <cwd>/.wivyn/skills', 'PROJ_WIVYN_WINS');
  await writeSkill(projectWivynDir, 'proj-agents-wins', 'From <cwd>/.wivyn/skills', 'PROJ_WIVYN_LOST_TO_PROJ_AGENTS');

  await writeSkill(projectAgentsDir, 'proj-agents-wins', 'From <cwd>/.agents/skills', 'PROJ_AGENTS_WINS');

  const previousHome = process.env.HOME;
  process.env.HOME = fakeUserHome;
  const host = await openRuntime({ home: wivynHome, dataDirectory, userHome: fakeUserHome, modules: [skillsModule] });
  const client = createClient(skills, () => ({ call: (module, method, input) => host.call({ module, method, input }), on: () => () => {} }));
  try {
    // Inside a specific project cwd, ~/.agents/skills is still discovered with scope: 'global'.
    const listed = await client.list({ cwd: projectDir });
    const byName = new Map(listed.map(skill => [skill.name, skill]));

    assert.equal(byName.get('global-only')?.scope, 'global');
    assert.equal(byName.get('global-only')?.description, 'From global ~/.agents/skills');
    assert.equal((await client.read({ name: 'global-only', cwd: projectDir })).instructions, 'GLOBAL_AGENTS_ONLY');
    assert.equal((await client.read({ name: 'global-only', cwd: projectDir })).scope, 'global');

    // <home>/skills overrides ~/.agents/skills.
    assert.equal(byName.get('home-wins')?.scope, 'global');
    assert.equal((await client.read({ name: 'home-wins', cwd: projectDir })).instructions, 'HOME_WINS');

    // <cwd>/.wivyn/skills overrides <home>/skills and ~/.agents/skills.
    assert.equal(byName.get('proj-wivyn-wins')?.scope, 'project');
    assert.equal((await client.read({ name: 'proj-wivyn-wins', cwd: projectDir })).instructions, 'PROJ_WIVYN_WINS');

    // <cwd>/.agents/skills has highest priority over all other roots.
    assert.equal(byName.get('proj-agents-wins')?.scope, 'project');
    assert.equal((await client.read({ name: 'proj-agents-wins', cwd: projectDir })).instructions, 'PROJ_AGENTS_WINS');

    // Without cwd, both <home>/skills and ~/.agents/skills remain available with <home>/skills taking precedence.
    const globalList = await client.list({});
    const globalByName = new Map(globalList.map(skill => [skill.name, skill]));
    assert.equal(globalByName.get('global-only')?.scope, 'global');
    assert.equal((await client.read({ name: 'home-wins' })).instructions, 'HOME_WINS');
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await host.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('formatSkillsPromptSection renders compact lines, truncates long descriptions, and enforces prompt budget', () => {
  const empty = formatSkillsPromptSection([]);
  assert.match(empty, /Available skills: none\./);
  assert.equal(empty.includes('baseDir'), false);

  const longDesc = 'A '.repeat(100) + 'tail-must-be-clipped';
  const rendered = formatSkillsPromptSection([
    {
      name: 'alpha',
      description: longDesc,
      path: '/home/u/.wivyn/skills/alpha/SKILL.md',
      scope: 'global',
      commands: ['run', 'check'],
    },
    {
      name: 'beta',
      description: 'Project workflow\nwith newline',
      path: '/repo/.agents/skills/beta/SKILL.md',
      scope: 'project',
    },
  ]);
  assert.match(rendered, /- alpha \(global\): .*… \(cmds: run, check\) \[\/home\/u\/\.wivyn\/skills\/alpha\/SKILL\.md\]/);
  assert.match(rendered, /- beta \(project\): Project workflow with newline \[\/repo\/\.agents\/skills\/beta\/SKILL\.md\]/);
  assert.equal(rendered.includes('tail-must-be-clipped'), false);
  assert.equal(rendered.includes('baseDir'), false);
  const alphaLine = rendered.split('\n').find(l => l.startsWith('- alpha '))!;
  const descMatch = /^- alpha \(global\): (.*?) \(cmds:/.exec(alphaLine);
  assert.ok(descMatch && descMatch[1]!.length <= MAX_SKILL_DESCRIPTION_CHARS);

  // Budget enforcement omits overflow skills with a clear footer.
  const many = Array.from({ length: 40 }, (_, i) => ({
    name: `skill-${String(i).padStart(2, '0')}`,
    description: `Description number ${i} for budget testing`,
    path: `/home/u/.agents/skills/skill-${String(i).padStart(2, '0')}/SKILL.md`,
    scope: 'global' as const,
  }));
  const budgeted = formatSkillsPromptSection(many, 900);
  assert.ok(budgeted.length <= 960, `expected budgeted output near 900 chars, got ${budgeted.length}`);
  assert.match(budgeted, /more skills omitted due to prompt budget/);
});
