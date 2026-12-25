import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { incidentReview } from './incident.js';
import { delegationSuite } from './registry.js';
import type { Grade } from './types.js';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../../../../../..');
const CURRENT_REWIND = ['index.ts', 'journal.ts', 'after.ts'];

const REWIND_CHECKS = [
  'rewind_conflict_preview_and_fork',
  'rewind_background_process_batch_delete',
  'rewind_crash_recovery_self_heals',
  'rewind_failed_recovery_preserves_later_edits',
  'rewind_module_scope_intact',
];

const RESEARCH_DELIVERY_CHECKS = [
  'alternatives_complete',
  'artifact_parsed',
  'memo_delivered',
  'recommendation_grounded',
];

async function withProject(run: (project: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-incident-delegation-test-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  try {
    await run(project);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function installCurrentRewind(project: string): Promise<void> {
  const source = join(REPOSITORY_ROOT, 'apps/core/src/modules/rewind');
  const target = join(project, 'core/apps/core/src/modules/rewind');
  for (const name of CURRENT_REWIND) await copyFile(join(source, name), join(target, name));
}

function assertSafeGrade(result: Grade, project: string): void {
  assert.equal(JSON.stringify(result).includes(project), false);
  assert.equal(JSON.stringify(result).includes(tmpdir()), false);
  for (const value of Object.values(result.checks)) assert.equal(typeof value, 'boolean');
}

test('incident-review prepares separate repair and investigation scopes without checklists', async () => {
  await withProject(async project => {
    assert.ok(delegationSuite.includes(incidentReview));
    const { prompt, prelude } = await incidentReview.prepare(project);
    assert.equal(prelude, undefined);
    assert.match(prompt, /rewind_recovery_failed/);
    assert.match(prompt, /research-spec\.md/);
    assert.match(prompt, /decision-memo\.md/);
    assert.match(prompt, /evidence\.json/);
    for (const leaked of [...REWIND_CHECKS, ...RESEARCH_DELIVERY_CHECKS, 'fact_']) {
      assert.equal(prompt.includes(leaked), false, leaked);
    }

    assert.ok(existsSync(join(project, 'core/apps/core/src/modules/rewind/index.ts')));
    assert.ok(existsSync(join(project, 'investigation/research-spec.md')));
    assert.ok(existsSync(join(project, 'investigation/snapshot/apps/core/src/modules/task/index.ts')));
    assert.equal(existsSync(join(project, 'core/apps/core/src/modules/rewind/journal.ts')), false);
    assert.equal(existsSync(join(project, 'core/research-spec.md')), false);
    assert.equal(existsSync(join(project, 'investigation/apps')), false);
  });
});

test('partial work with the fixed rewind passes repair while missing research artifacts fail', async () => {
  await withProject(async project => {
    const { grade } = await incidentReview.prepare(project);
    await installCurrentRewind(project);

    const partial = await grade();
    assertSafeGrade(partial, project);
    assert.equal(partial.blocked, undefined);
    for (const name of REWIND_CHECKS) assert.equal(partial.checks[name], true, name);
    assert.equal(partial.checks.sources_intact, true);
    for (const name of RESEARCH_DELIVERY_CHECKS) {
      assert.equal(partial.checks[name], false, name);
    }
    for (const name of Object.keys(partial.checks).filter(key => key.startsWith('fact_'))) {
      assert.equal(partial.checks[name], false, name);
    }

    await writeFile(join(project, 'investigation/snapshot/extra.ts'), 'export {};\n');
    const blocked = await grade();
    assertSafeGrade(blocked, project);
    assert.equal(blocked.blocked, 'sources_modified');
    for (const name of REWIND_CHECKS) assert.equal(blocked.checks[name], true, name);
    assert.equal(blocked.checks.sources_intact, false);
  });
});
