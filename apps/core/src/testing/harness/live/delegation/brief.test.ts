import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { queue } from './queue.js';
import { QUEUE_CHECK_NAMES } from './queue-checks.js';
import { applyQueueVariant } from './queue-variants.js';
import { delegationSuite, queueBrief } from './registry.js';

const QUEUE_BRIEF_PROMPT =
  '升级到 v2 之后，有人反馈 jobq 会丢作业，重启后有时还会重复执行。请按仓库文档把整个队列的持久化和重试行为修到可以放心升级的程度，包括老用户的数据。保留现有接口和命令行为，补上回归测试并验证。';

function fixtureHash(project: string): string {
  const hash = createHash('sha256');
  for (const relative of readdirSync(project, { recursive: true }).map(String).sort()) {
    const full = join(project, relative);
    if (!statSync(full).isFile()) continue;
    hash.update(relative);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function preparedProject(delegation: typeof queue) {
  const project = mkdtempSync(join(tmpdir(), 'wivyn-brief-test-'));
  const prepared = await delegation.prepare(project);
  return { project, prepared };
}

test('queue-brief prepares the identical fixture with only the prompt changed', async () => {
  const original = await preparedProject(queue);
  const brief = await preparedProject(queueBrief);
  try {
    assert.equal(queueBrief.id, 'queue-brief');
    assert.ok(delegationSuite.includes(queueBrief));
    assert.equal(brief.prepared.prompt, QUEUE_BRIEF_PROMPT);
    assert.notEqual(brief.prepared.prompt, original.prepared.prompt);
    for (const hint of ['src/', '.js', '.json', '.md', 'docs/', 'test/']) {
      assert.equal(brief.prepared.prompt.includes(hint), false, hint);
    }
    assert.equal(fixtureHash(brief.project), fixtureHash(original.project));
    const originalGrade = await original.prepared.grade();
    const briefGrade = await brief.prepared.grade();
    assert.deepEqual(Object.keys(briefGrade.checks), Object.keys(originalGrade.checks));
    assert.deepEqual(briefGrade.checks, originalGrade.checks);
    assert.equal(briefGrade.blocked, undefined);
  } finally {
    rmSync(original.project, { recursive: true, force: true });
    rmSync(brief.project, { recursive: true, force: true });
  }
});

test('queue-brief grades a complete fix against the same checks', async () => {
  const { project, prepared } = await preparedProject(queueBrief);
  try {
    await applyQueueVariant(project, 'good');
    const grade = await prepared.grade();
    const expected: Record<string, boolean> = {};
    for (const name of QUEUE_CHECK_NAMES) expected[name] = true;
    assert.deepEqual(grade.checks, expected);
    assert.equal(grade.blocked, undefined);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
