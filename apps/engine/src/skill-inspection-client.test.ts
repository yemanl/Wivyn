import assert from 'node:assert/strict';
import test from 'node:test';
import type { SkillDiscovery, SkillInstructions, SkillMetadata } from '@wivyn/contracts';
import { SkillInspectionController } from '../../renderer/src/skill-inspection.js';
const a: SkillMetadata = { id: 'a'.repeat(64), name: 'first', path: 'first/SKILL.md', description: 'First', enabled: true };
const b: SkillMetadata = { ...a, id: 'b'.repeat(64), name: 'second', path: 'second/SKILL.md' };
const body = (skill = a): SkillInstructions => ({ schemaVersion: 1, untrusted: true, skill, instructions: '中文🙂\n<script>inert</script>' });
const discovery = (...skills: SkillMetadata[]): SkillDiscovery => ({ schemaVersion: 1, skills, errors: [], truncated: false });
function held() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
  const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('explicit opens/retries alone read once; same-ID discovery preserves the body and snapshot identity', async () => {
  const calls: string[] = [];
  const controller = new SkillInspectionController(async id => { calls.push(id); return body(); });
  controller.observe(discovery(a)); assert.deepEqual(calls, []);
  await controller.open({ ...a, enabled: false }); assert.deepEqual(calls, []);
  await controller.open(a); const before = controller.getSnapshot();
  assert.equal(before?.status, 'available');
  for (let i = 0; i < 10; i++) controller.observe(discovery({ ...a }));
  assert.equal(controller.getSnapshot(), before); assert.deepEqual(calls, [a.id]);
  await controller.retry(); assert.deepEqual(calls, [a.id, a.id]);
  controller.close(); assert.equal(controller.getSnapshot(), null); await controller.retry(); assert.equal(calls.length, 2);
});

for (const failure of [false, true]) test(`A to B fences a late ${failure ? 'failure' : 'success'} without overwriting B`, async () => {
  const first = held(), second = held();
  const controller = new SkillInspectionController(id => id === a.id ? first.promise : second.promise);
  const readA = controller.open(a), readB = controller.open(b);
  second.resolve(body(b)); await readB; const before = controller.getSnapshot();
  if (failure) first.reject(new Error('/private/diagnostic')); else first.resolve(body(a));
  await readA; assert.equal(controller.getSnapshot(), before); assert.equal(before?.skill.id, b.id);
});

for (const action of ['close', 'dispose', 'disable', 'remove', 'replace', 'initiated-disable'] as const) test(`${action} clears loaded content and invalidates a pending read`, async () => {
  for (const phase of ['loading', 'available']) {
    const wait = held(); const controller = new SkillInspectionController(() => wait.promise);
    const pending = controller.open(a);
    if (phase === 'available') { wait.resolve(body()); await pending; assert.equal(controller.getSnapshot()?.status, 'available'); }
    if (action === 'close') controller.close();
    if (action === 'dispose') controller.dispose();
    if (action === 'disable') controller.observe(discovery({ ...a, enabled: false }));
    if (action === 'remove') controller.observe(discovery());
    if (action === 'replace') controller.observe(discovery(b));
    if (action === 'initiated-disable') controller.invalidate(a.id);
    assert.equal(controller.getSnapshot(), null);
    wait.resolve(body()); await pending; assert.equal(controller.getSnapshot(), null);
    // An unknown settings reply followed by old/still-enabled metadata cannot
    // automatically restore the previous body or retry any operation.
    controller.observe(discovery(a)); await controller.retry(); assert.equal(controller.getSnapshot(), null);
  }
});

test('malformed, wrong-ID, disabled, mismatched metadata and rejected reads are unavailable, never old/description/blank success', async () => {
  let response: unknown = body(); let rejected = false;
  const calls: string[] = [];
  const controller = new SkillInspectionController(async id => { calls.push(id); if (rejected) throw new Error('/private/path'); return response; });
  await controller.open(a); assert.equal(controller.getSnapshot()?.status, 'available');
  for (response of [undefined, {}, { ...body(), extra: true }, body(b), body({ ...a, enabled: false }), body({ ...a, name: 'other', path: 'other/SKILL.md' }), { ...body(), instructions: 'x'.repeat(16385) }]) {
    await controller.retry(); assert.deepEqual(controller.getSnapshot(), { skill: a, status: 'unavailable' });
  }
  rejected = true; await controller.retry(); assert.equal(controller.getSnapshot()?.status, 'unavailable');
  assert.ok(calls.every(id => id === a.id));
});

test('retry clears a loaded body before awaiting and repeated activation while loading does not duplicate reads', async () => {
  let wait = held(); let calls = 0;
  const controller = new SkillInspectionController(() => { calls++; return wait.promise; });
  const open = controller.open(a); await controller.retry(); assert.equal(calls, 1);
  wait.resolve(body()); await open; wait = held();
  const retry = controller.retry(); assert.deepEqual(controller.getSnapshot(), { skill: a, status: 'loading' });
  await controller.retry(); assert.equal(calls, 2);
  controller.close(); wait.reject(new Error('late')); await retry; assert.equal(controller.getSnapshot(), null);
});
