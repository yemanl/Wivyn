import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, mkdir, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTaskCustody, readTaskConfirmations } from '../task-confirmations.js';
import type { ReviewedTaskAdmission, TaskSummary } from '@wivyn/contracts';
const input = (conversationId: ReviewedTaskAdmission['conversationId'] = randomUUID()): ReviewedTaskAdmission => ({ conversationId, taskId: randomUUID(), requestId: randomUUID(), content: 'Saved exact 中文 <b>instructions</b>', capabilities: [{ id: randomUUID(), label: 'Original review label' }], budget: { modelRequests: 2, toolCalls: 0, durationMs: 5000 }, retryOf: null });
const binding = ({ conversationId, taskId, requestId }: ReviewedTaskAdmission) => ({ conversationId, taskId, requestId });
async function fixture() { const directory = await mkdtemp(join(tmpdir(), 'wivyn-custody-')); return { directory, path: join(directory, 'desktop-task-confirmations.json'), close: () => rm(directory, { recursive: true, force: true }) }; }

test('capture to full controller recreation preserves complete review before forwarding; absent inspection never sends', async () => {
  const f = await fixture(); const original = input(); original.retryOf = randomUUID(); let sends = 0;
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: 'absent' as const }), forward: async (value: ReviewedTaskAdmission) => {
    sends++; assert.deepEqual(await readTaskConfirmations(f.path), [value]); throw new Error('runtime_unavailable');
  } };
  try {
    let custody = await createTaskCustody(f.path, ports); await assert.rejects(custody.confirm(original)); assert.equal(sends, 1);
    custody.seal(); await custody.drain(); custody = await createTaskCustody(f.path, ports);
    assert.deepEqual(await custody.summaries(), [binding(original)]); assert.deepEqual(await custody.read(binding(original)), original);
    assert.deepEqual(await custody.reconcile(original), { input: original, disposition: 'absent' }); assert.equal(sends, 1);
    assert.equal((await stat(f.path)).mode & 0o777, 0o600);
    await custody.release(original); assert.deepEqual(await readTaskConfirmations(f.path), []);
  } finally { await f.close(); }
});
test('A held forward does not block B capture; exact matched acceptance cleans only A and late old proof cannot delete replacement', async () => {
  const f = await fixture(); const a = input(), b = input(); let release!: () => void; const admitted = new Set<string>();
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: admitted.has(input.taskId) ? 'matched' as const : 'absent' as const }), forward: async (value: ReviewedTaskAdmission) => {
    admitted.add(value.taskId); if (value.taskId === a.taskId) await new Promise<void>(r => { release = r; }); return {} as TaskSummary;
  } };
  try {
    const custody = await createTaskCustody(f.path, ports); const first = custody.confirm(a);
    while (!release) await new Promise(r => setImmediate(r));
    await custody.confirm(b); assert.equal((await custody.summaries()).length, 2);
    release(); await first;
    const proof = await custody.reconcile(a); await custody.acknowledge(proof); assert.deepEqual(await custody.summaries(), [binding(b)]);
    // Reconciled DTOs expose a string, rather than randomUUID's narrower return type.
    const retainedOrigin: ReviewedTaskAdmission['conversationId'] = proof.input.conversationId;
    const newer = input(retainedOrigin);
    assert.equal(newer.conversationId, a.conversationId);
    assert.notEqual(newer.taskId, a.taskId); assert.notEqual(newer.requestId, a.requestId);
    await custody.confirm(newer);
    await assert.rejects(custody.acknowledge(proof), /confirmation_conflict/); assert.deepEqual(await custody.read(binding(newer)), newer);
    await assert.rejects(custody.release(b), /confirmation_conflict/);
    assert.deepEqual(await readTaskConfirmations(f.path), [b, newer]);
  } finally { await f.close(); }
});
test('capture persistence failure performs zero forward, latches uncertainty and preserves earlier custody after restart', async () => {
  const f = await fixture(); const a = input(); let sends = 0;
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: 'absent' as const }), forward: async () => { sends++; return {} as TaskSummary; } };
  try {
    const custody = await createTaskCustody(f.path, ports); await custody.confirm(a); await mkdir(f.path + '.tmp');
    await assert.rejects(custody.confirm(input()), /confirmation_uncertain/); assert.equal(sends, 1);
    await assert.rejects(custody.summaries(), /confirmation_uncertain/); await assert.rejects(custody.release(a), /confirmation_uncertain/);
    assert.deepEqual(await readTaskConfirmations(f.path), [a]);
    const fresh = await createTaskCustody(f.path, ports); assert.deepEqual(await fresh.read(binding(a)), a);
  } finally { await f.close(); }
});
test('malformed/unsupported/oversized/duplicate journals remain unchanged and never forward', async () => {
  const f = await fixture(); let sends = 0; const a = input();
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: 'absent' as const }), forward: async () => { sends++; return {} as TaskSummary; } };
  try {
    for (const contents of ['{', JSON.stringify({ schemaVersion: 42, entries: [] }), JSON.stringify({ schemaVersion: 1, entries: [a, { ...input(), taskId: a.taskId }] }), ' '.repeat(4_194_305)]) {
      await writeFile(f.path, contents); const custody = await createTaskCustody(f.path, ports);
      await assert.rejects(custody.summaries(), /confirmation_unavailable/); await assert.rejects(custody.confirm(input()));
      assert.equal(await readFile(f.path, 'utf8'), contents); assert.equal(sends, 0);
    }
  } finally { await f.close(); }
});
test('64-entry capacity and changed reuse fail before write/forward; cleanup failure stays visibly uncertain', async () => {
  const f = await fixture(); let sends = 0;
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: 'absent' as const }), forward: async () => { sends++; return {} as TaskSummary; } };
  try {
    const custody = await createTaskCustody(f.path, ports); const entries = Array.from({ length: 64 }, () => input());
    for (const e of entries) await custody.confirm(e);
    const before = await readFile(f.path); await assert.rejects(custody.confirm(input()), /confirmation_full/);
    await assert.rejects(custody.confirm({ ...entries[0]!, content: 'changed' }), /confirmation_conflict/);
    assert.equal(sends, 64); assert.deepEqual(await readFile(f.path), before);
    await mkdir(f.path + '.tmp'); await assert.rejects(custody.release(entries[0]!), /confirmation_uncertain/);
    assert.deepEqual(await readFile(f.path), before); await assert.rejects(custody.confirm(input()), /confirmation_uncertain/);
  } finally { await f.close(); }
});

test('ordered release cannot overtake a timed-out earlier forward; seal retains captured work without forwarding', async () => {
  const f = await fixture(); const a = input(); let release!: () => void; let comparisonCalls = 0; let matched = false;
  const ports = {
    compare: async (input: ReviewedTaskAdmission) => { comparisonCalls++; return { input, disposition: matched ? 'matched' as const : 'absent' as const }; },
    forward: async () => { await new Promise<void>(r => { release = r; }); matched = true; throw new Error('runtime_unavailable'); },
  };
  try {
    const custody = await createTaskCustody(f.path, ports); const send = custody.confirm(a); const caught = assert.rejects(send);
    while (!release) await new Promise(r => setImmediate(r));
    const cancel = custody.release(a); const refused = assert.rejects(cancel, /confirmation_conflict/);
    assert.equal(comparisonCalls, 0); release(); await caught; await refused;
    assert.deepEqual(await custody.read(binding(a)), a);
    custody.seal(); await assert.rejects(custody.confirm(input()), /runtime_unavailable/); await custody.drain();
    assert.deepEqual(await readTaskConfirmations(f.path), [a]);
  } finally { await f.close(); }
});

test('actual cleanup rename failure preserves bytes and latches mutations; oversized request fails before capture/forward', async () => {
  const f = await fixture(); const a = input(); let sends = 0;
  const ports = { compare: async (input: ReviewedTaskAdmission) => ({ input, disposition: 'absent' as const }), forward: async () => { sends++; return {} as TaskSummary; } };
  try {
    const custody = await createTaskCustody(f.path, ports);
    const oversized = { ...a, content: '\u0001'.repeat(8000), capabilities: Array.from({ length: 64 }, () => ({ id: randomUUID(), label: '\u0001'.repeat(120) })) };
    assert.throws(() => custody.confirm(oversized), /confirmation_full/); assert.equal(sends, 0);
    await assert.rejects(readFile(f.path), { code: 'ENOENT' });
    await custody.confirm(a); const before = await readFile(f.path);
    const { rename } = await import('node:fs/promises'); await rename(f.path, f.path + '.preserved'); await mkdir(f.path);
    await assert.rejects(custody.release(a), /confirmation_uncertain/);
    assert.deepEqual(await readFile(f.path + '.preserved'), before); assert.equal((await stat(f.path)).isDirectory(), true);
    await assert.rejects(custody.summaries(), /confirmation_uncertain/); assert.equal(sends, 1);
  } finally { await f.close(); }
});
test('connected custody/preload result retires only definite capacity/size rejection; uncertainty and forward errors stay unknown', async () => {
  const { captureTaskConfirmation } = await import('../task-confirmation-admission.js');
  const { TaskCustodyRequestSchema, TaskCustodyReplySchema, validateTaskConfirmationAdmissionResult } = await import('@wivyn/contracts');
  const { createTaskAdmissions } = await import('../../../renderer/src/features/tasks/admission-recovery.js');
  const f = await fixture(); let sends = 0;
  const custody = await createTaskCustody(f.path, { compare: async input => ({ input, disposition: 'absent' }), forward: async () => { sends++; throw new Error('runtime_unavailable'); } });
  const admit = async (input: ReviewedTaskAdmission) => {
    const req = TaskCustodyRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation: 'confirm', input });
    const reply = TaskCustodyReplySchema.parse({ schemaVersion: 12, id: req.id, kind: 'confirm', value: await captureTaskConfirmation(input, value => custody.confirm(value)) });
    assert.equal(reply.id, req.id); assert.equal(reply.kind, 'confirm'); if (reply.kind !== 'confirm') throw new Error();
    const result = validateTaskConfirmationAdmissionResult(reply.value, input);
    if ('admission' in result) throw new Error('confirmation_not_attempted');
    return result;
  };
  const session = createTaskAdmissions({ admit, confirmations: custody, task: async () => { throw new Error('must_not_read_detail'); } });
  try {
    const oversized = { ...input(), content: '\u0001'.repeat(8000), capabilities: Array.from({ length: 64 }, () => ({ id: randomUUID(), label: '\u0001'.repeat(120) })) };
    await assert.rejects(session.confirm(oversized), /confirmation_not_attempted/);
    assert.equal(session.get(oversized.conversationId), undefined); assert.equal(session.released(oversized), true); assert.equal(sends, 0);
    const entries = Array.from({ length: 64 }, () => input());
    for (const saved of entries) await assert.rejects(custody.confirm(saved), /runtime_unavailable/);
    const before = await readFile(f.path); const rejected = input();
    await assert.rejects(session.confirm(rejected), /confirmation_not_attempted/);
    assert.equal(session.get(rejected.conversationId), undefined); assert.deepEqual(await readFile(f.path), before); assert.equal(sends, 64);
    await custody.release(entries[0]!); await mkdir(f.path + '.tmp');
    const uncertain = input(); await assert.rejects(session.confirm(uncertain), /confirmation_uncertain/);
    assert.equal(session.get(uncertain.conversationId), uncertain); assert.equal(sends, 64);
    await assert.rejects(captureTaskConfirmation(input(), async () => { throw new Error('confirmation_full'); }), /confirmation_full/);
  } finally { await f.close(); }
});
