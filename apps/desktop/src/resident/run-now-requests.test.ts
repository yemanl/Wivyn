import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunNowCustody, readRunNowRequests, RunNowPreflightError } from '../run-now-requests.js';
import { createRunReceipt, createRunReceiptSession } from '../../../renderer/src/features/routines/run-receipt.js';
import { createRunNowRecovery, createRunNowRecoverySession } from '../../../renderer/src/features/routines/run-now-recovery.js';
import type { RunNowInput, Occurrence, Routine } from '@wivyn/contracts';
const input = (): RunNowInput => ({ conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 1 });
const ack = (i: RunNowInput): Occurrence => ({ occurrenceId: randomUUID(), routineId: i.routineId, revision: i.expectedRevision, kind: 'run_now', scheduledAt: new Date().toISOString(), status: 'reserved', reason: 'none', taskId: null });
async function fixture() { const directory = await mkdtemp(join(tmpdir(), 'wivyn-run-custody-')); return { path: join(directory, 'desktop-run-now-requests.json'), close: () => rm(directory, { recursive: true, force: true }) }; }
test('regression: destroy every Renderer receipt/session after a lost committed ACK; real-disk custody restores the original tuple without resend', async () => {
  const f = await fixture(); let sends = 0; const committed = new Map<string, Occurrence>();
  const ports = { compare: async (i: RunNowInput) => committed.has(i.requestId) ? { input: i, disposition: 'accepted' as const, acknowledgement: committed.get(i.requestId)! } : { input: i, disposition: 'absent' as const }, forward: async (i: RunNowInput) => { assert.deepEqual((await readRunNowRequests(f.path))[0]!.input, i); sends++; committed.set(i.requestId, ack(i)); throw new Error('runtime_unavailable'); } };
  try {
    let custody = await createRunNowCustody(f.path, ports);
    const i = input(); const routine: Routine = { routineId: i.routineId, revision: 1, conversationId: i.conversationId, title: 'Original', content: 'Saved', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' }, status: 'active', confirmedAt: new Date().toISOString(), nextAt: null };
    const old = createRunReceipt({ runNow: async () => { throw new Error('bypass'); }, runNowRequests: custody }, createRunReceiptSession());
    await assert.rejects(old.operation(routine)()); old.dispose(); custody.seal(); await custody.drain();
    const saved = (await readRunNowRequests(f.path))[0]!;
    assert.equal(createRunReceiptSession().state().receipt, null); // The old implementation loses its only identity here.
    custody = await createRunNowCustody(f.path, ports);
    const recovery = createRunNowRecovery(custody, createRunNowRecoverySession());
    await recovery.refresh(); await recovery.inspect(saved.input); await recovery.compare();
    assert.equal(recovery.state().phase, 'accepted'); assert.deepEqual(recovery.state().entry, saved); assert.equal(sends, 1);
    await recovery.acknowledge(); assert.deepEqual(await readRunNowRequests(f.path), []); assert.equal((await stat(f.path)).mode & 0o777, 0o600);
  } finally { await f.close(); }
});
test('captured absent request survives recreation; retries unchanged only explicitly and acceptance wins a retry race', async () => {
  const f = await fixture(); const i = input(); let accepted: Occurrence | null = null, sends = 0;
  const ports = { compare: async (v: RunNowInput) => accepted ? { input: v, disposition: 'accepted' as const, acknowledgement: accepted } : { input: v, disposition: 'absent' as const }, forward: async (v: RunNowInput) => { assert.deepEqual(v, i); sends++; if (sends === 1) throw new Error('runtime_unavailable'); accepted = ack(v); return accepted; } };
  try {
    let c = await createRunNowCustody(f.path, ports); await assert.rejects(c.capture(i)); const saved = await c.summaries(); c.seal(); await c.drain();
    c = await createRunNowCustody(f.path, ports); assert.deepEqual(await c.summaries(), saved); await c.read(i); await c.reconcile(i); assert.equal(sends, 1);
    // A repeated exact control while absence is still authoritative forwards the
    // same saved request, exactly like an explicit original retry.
    assert.deepEqual(await c.capture(i), accepted); assert.equal(sends, 2);
    await c.capture(i); assert.equal(sends, 2, 'accepted repeat returns the immutable acknowledgement without resend');
    assert.equal((await c.retry(i)).disposition, 'accepted'); assert.equal(sends, 2); await assert.rejects(c.release(i), /run_now_conflict/);
    await c.acknowledge(await c.reconcile(i)); assert.deepEqual(await c.summaries(), []);
  } finally { await f.close(); }
});
test('held A forward does not block B capture; release cannot pass earlier forwarding; seal drains captured requests', async () => {
  const f = await fixture(); const a = input(), b = input(); let release!: () => void, matched = false;
  const ports = { compare: async (i: RunNowInput) => matched && i.requestId === a.requestId ? { input: i, disposition: 'accepted' as const, acknowledgement: aAck } : { input: i, disposition: 'absent' as const }, forward: async (i: RunNowInput) => { if (i.requestId === a.requestId) { await new Promise<void>(r => { release = r; }); matched = true; } return ack(i); } }; const aAck = ack(a);
  try {
    const c = await createRunNowCustody(f.path, ports); const first = c.capture(a); while (!release) await new Promise(r => setImmediate(r));
    await c.capture(b); assert.equal((await c.summaries()).length, 2);
    const removal = assert.rejects(c.release(a), /run_now_conflict/); release(); await first; await removal;
    c.seal(); await c.drain(); await assert.rejects(c.retry(b), /runtime_unavailable/); assert.equal((await readRunNowRequests(f.path)).length, 2);
  } finally { await f.close(); }
});
test('failed save forwards zero and preserves all prior bytes; uncertainty latches reads/actions until recreation', async () => {
  const f = await fixture(); let sends = 0; const a = input(); const ports = { compare: async (i: RunNowInput) => ({ input: i, disposition: 'absent' as const }), forward: async (i: RunNowInput) => { sends++; return ack(i); } };
  try {
    const c = await createRunNowCustody(f.path, ports); await c.capture(a); const before = await readFile(f.path); await mkdir(f.path + '.tmp');
    await assert.rejects(c.capture(input()), /run_now_uncertain/); assert.equal(sends, 1); assert.deepEqual(await readFile(f.path), before);
    await assert.rejects(c.summaries(), /run_now_uncertain/); await assert.rejects(c.release(a), /run_now_uncertain/);
    const reopened = await createRunNowCustody(f.path, ports); assert.deepEqual((await reopened.summaries())[0]!.input, a);
  } finally { await f.close(); }
});
test('64 entries reject preflight with no eviction; changed tuple/control reuse and stale cleanup cannot delete replacements', async () => {
  const f = await fixture(); let sends = 0; const ports = { compare: async (i: RunNowInput) => ({ input: i, disposition: 'absent' as const }), forward: async (i: RunNowInput) => { sends++; return ack(i); } };
  try {
    const c = await createRunNowCustody(f.path, ports); const entries = Array.from({ length: 64 }, input); for (const i of entries) await c.capture(i);
    const before = await readFile(f.path); await assert.rejects(c.capture(input()), RunNowPreflightError); assert.equal(sends, 64); assert.deepEqual(await readFile(f.path), before);
    await assert.rejects(c.capture({ ...entries[0]!, expectedRevision: 2 }), /run_now_conflict/);
    await c.release(entries[0]!); const replacement = { ...input(), routineId: entries[0]!.routineId }; await c.capture(replacement);
    await assert.rejects(c.release(entries[0]!), /run_now_conflict/); assert.deepEqual((await c.read(replacement)).input, replacement);
  } finally { await f.close(); }
});
test('malformed, truncated, invalid UTF8, oversize, unsupported, duplicate and nonregular custody stays preserved', async () => {
  const f = await fixture(); let sends = 0; const ports = { compare: async (i: RunNowInput) => ({ input: i, disposition: 'absent' as const }), forward: async (i: RunNowInput) => { sends++; return ack(i); } };
  try {
    const e = { input: input(), capturedAt: new Date().toISOString() };
    for (const bytes of [Buffer.from('{'), Buffer.from([0xff]), Buffer.from(' '.repeat(65_537)), Buffer.from(JSON.stringify({ schemaVersion: 42, entries: [] })), Buffer.from(JSON.stringify({ schemaVersion: 1, entries: [e, e] }))]) {
      await writeFile(f.path, bytes); const c = await createRunNowCustody(f.path, ports); await assert.rejects(c.capture(input()), /run_now_unavailable/); assert.deepEqual(await readFile(f.path), bytes);
    }
    await rm(f.path); await mkdir(f.path); const c = await createRunNowCustody(f.path, ports); await assert.rejects(c.summaries()); assert.equal((await stat(f.path)).isDirectory(), true); assert.equal(sends, 0);
  } finally { await f.close(); }
});
test('legacy exact retry after an absent first forward forwards the unchanged saved control and returns its accepted proof', async () => {
  const f = await fixture(); const i = input(); let accepted: Occurrence | null = null, sends = 0;
  const ports = { compare: async (v: RunNowInput) => accepted ? { input: v, disposition: 'accepted' as const, acknowledgement: accepted } : { input: v, disposition: 'absent' as const },
    forward: async (v: RunNowInput) => { assert.deepEqual(v, i); sends++; if (sends === 1) throw new Error('runtime_unavailable'); accepted = ack(v); return accepted; } };
  try {
    let c = await createRunNowCustody(f.path, ports); await assert.rejects(c.capture(i)); c.seal(); await c.drain();
    c = await createRunNowCustody(f.path, ports);
    const acknowledged = await c.capture(i); assert.deepEqual(acknowledged, accepted); assert.equal(sends, 2);
    await c.capture(i); assert.equal(sends, 2);
    assert.deepEqual(await c.read(i), { input: i, capturedAt: (await c.read(i)).capturedAt });
  } finally { await f.close(); }
});
test('a committed ACK is returned for an exact repeat without forwarding; a different tuple is a conflict', async () => {
  const f = await fixture(); const i = input(); const committed = ack(i); let sends = 0;
  const ports = { compare: async (v: RunNowInput) => ({ input: v, disposition: 'accepted' as const, acknowledgement: committed }), forward: async () => { sends++; return committed; } };
  try {
    const c = await createRunNowCustody(f.path, ports); assert.deepEqual(await c.capture(i), committed); assert.equal(sends, 0, 'already-accepted initial capture reports the committed ACK without forwarding');
    assert.deepEqual(await c.capture(i), committed); assert.equal(sends, 0);
    await assert.rejects(c.capture({ ...i, expectedRevision: 2 }), /run_now_conflict/); assert.equal(sends, 0);
  } finally { await f.close(); }
});
test('acknowledge compares complete retained proof by structure, not object property order', async () => {
  const f = await fixture(); const i = input(); const retained = ack(i);
  const ports = { compare: async (v: RunNowInput) => ({ input: v, disposition: 'accepted' as const, acknowledgement: retained }), forward: async () => retained };
  try {
    const c = await createRunNowCustody(f.path, ports); await c.capture(i);
    const proof = await c.reconcile(i); if (proof.disposition !== 'accepted') throw new Error();
    const reordered = { acknowledgement: { ...proof.acknowledgement }, disposition: 'accepted' as const, input: { ...proof.input } };
    await c.acknowledge(reordered); assert.deepEqual(await c.summaries(), []);
  } finally { await f.close(); }
});
test('a successful legacy forward is acknowledged so the same routine can run again, while a lost reply keeps custody', async () => {
  const f = await fixture(); const first = input(); let sends = 0; const committed = new Map<string, ReturnType<typeof ack>>();
  const ports = { compare: async (i: RunNowInput) => { const saved = committed.get(i.requestId); return saved ? { input: i, disposition: 'accepted' as const, acknowledgement: saved } : { input: i, disposition: 'absent' as const }; },
    forward: async (i: RunNowInput) => { sends++; const saved = ack(i); committed.set(i.requestId, saved); return saved; } };
  try {
    const c = await createRunNowCustody(f.path, ports);
    const firstAck = await c.capture(first);
    // The production legacy path compares the committed ACK and then acknowledges it.
    const proof = await c.reconcile(first); if (proof.disposition !== 'accepted') throw new Error();
    assert.equal(proof.acknowledgement.occurrenceId, firstAck.occurrenceId);
    await c.acknowledge(proof);
    assert.deepEqual(await c.summaries(), []);
    // A later explicit request for the same routine is a new operation, not a conflict.
    const second = { ...input(), routineId: first.routineId };
    await c.capture(second);
    assert.equal(sends, 2); assert.equal((await c.summaries())[0]!.input.requestId, second.requestId);
  } finally { await f.close(); }
});
test('an unacknowledged legacy custody entry still conflicts with a changed request and is never silently replaced', async () => {
  const f = await fixture(); const first = input(); let sends = 0;
  const ports = { compare: async (i: RunNowInput) => ({ input: i, disposition: 'absent' as const }), forward: async () => { sends++; throw new Error('runtime_unavailable'); } };
  try {
    const c = await createRunNowCustody(f.path, ports); await assert.rejects(c.capture(first), /runtime_unavailable/);
    await assert.rejects(c.capture({ ...input(), routineId: first.routineId }), /run_now_conflict/);
    assert.equal(sends, 1); assert.equal((await c.summaries()).length, 1);
  } finally { await f.close(); }
});
test('legacy acknowledgement requires exact retained identity and accepted evidence, and retires only its tuple', async () => {
  const f = await fixture(); const a = input(), b = input(); let release!: () => void;
  const committed = new Map<string, ReturnType<typeof ack>>(); let compares = 0;
  const ports = { compare: async (i: RunNowInput) => { compares++; const saved = committed.get(i.requestId); return saved ? { input: i, disposition: 'accepted' as const, acknowledgement: saved } : { input: i, disposition: 'absent' as const }; },
    forward: async (i: RunNowInput) => { const value = ack(i); committed.set(i.requestId, value); if (i.requestId === a.requestId) await new Promise<void>(r => { release = r; }); return value; } };
  try {
    const c = await createRunNowCustody(f.path, ports); const first = c.capture(a);
    while (!release) await new Promise(r => setImmediate(r));
    const proofForA = committed.get(a.requestId)!;
    // B is independent and stays usable while A's forward is held.
    await c.capture(b);
    // A different routine's tuple never retires A (B is not held, so this resolves).
    await assert.rejects(c.legacyAck({ ...b, occurrenceId: proofForA.occurrenceId }), /run_now_conflict/);
    assert.equal((await c.summaries()).length, 2);
    // Queue the exact ACK behind A's own held forward, then release.
    const ackA = c.legacyAck({ ...a, occurrenceId: proofForA.occurrenceId });
    release(); await first; await ackA;
    assert.ok(compares >= 1);
    assert.deepEqual((await c.summaries()).map(e => e.input.requestId), [b.requestId]);
    // A wrong occurrence acknowledgement for the retained B entry removes nothing.
    await assert.rejects(c.legacyAck({ ...b, occurrenceId: randomUUID() }), /run_now_conflict/);
    assert.equal((await c.summaries()).length, 1);
  } finally { await f.close(); }
});
test('direct legacy acknowledgement cannot bypass accepted comparison: absent evidence removes nothing', async () => {
  const f = await fixture(); const a = input(); let sends = 0;
  const ports = { compare: async (i: RunNowInput) => ({ input: i, disposition: 'absent' as const }), forward: async () => { sends++; throw new Error('runtime_unavailable'); } };
  try {
    const c = await createRunNowCustody(f.path, ports); await assert.rejects(c.capture(a), /runtime_unavailable/);
    // The forward failed and Engine has no evidence: a fabricated ACK must not clear.
    await assert.rejects(c.legacyAck({ ...a, occurrenceId: randomUUID() }), /run_now_conflict/);
    assert.equal((await c.summaries()).length, 1); assert.equal(sends, 1);
  } finally { await f.close(); }
});
test('a legacy reply withheld after commit keeps custody recoverable across controller recreation', async () => {
  const f = await fixture(); const i = input(); const committed = new Map<string, ReturnType<typeof ack>>(); let sends = 0;
  const ports = { compare: async (v: RunNowInput) => committed.has(v.requestId) ? { input: v, disposition: 'accepted' as const, acknowledgement: committed.get(v.requestId)! } : { input: v, disposition: 'absent' as const },
    forward: async (v: RunNowInput) => { sends++; const value = ack(v); committed.set(v.requestId, value); return value; } };
  try {
    let c = await createRunNowCustody(f.path, ports);
    const delivered = await c.legacyCapture(i, async () => i.conversationId);
    assert.equal(delivered.acknowledgement.occurrenceId, committed.get(i.requestId)!.occurrenceId);
    // The Renderer/main reply was lost here: no legacyAck ran, so custody must survive.
    assert.equal((await c.summaries()).length, 1);
    c.seal(); await c.drain();
    c = await createRunNowCustody(f.path, ports);
    assert.deepEqual((await c.summaries())[0]!.input, i);
    const proof = await c.reconcile(i); assert.equal(proof.disposition, 'accepted');
    if (proof.disposition !== 'accepted') throw new Error();
    await c.acknowledge(proof); assert.deepEqual(await c.summaries(), []);
    assert.equal(sends, 1, 'recovery never re-forwarded the committed request');
  } finally { await f.close(); }
});
test('a legacy acknowledgement for a held routine cannot resolve before that forward completes', async () => {
  const f = await fixture(); const a = input(); let release!: () => void; const committed = new Map<string, ReturnType<typeof ack>>();
  const ports = { compare: async (i: RunNowInput) => { const saved = committed.get(i.requestId); return saved ? { input: i, disposition: 'accepted' as const, acknowledgement: saved } : { input: i, disposition: 'absent' as const }; },
    forward: async (i: RunNowInput) => { const value = ack(i); committed.set(i.requestId, value); await new Promise<void>(r => { release = r; }); return value; } };
  try {
    const c = await createRunNowCustody(f.path, ports); const first = c.capture(a);
    while (!release) await new Promise(r => setImmediate(r));
    let settled = false; const ack = c.legacyAck({ ...a, occurrenceId: committed.get(a.requestId)!.occurrenceId }).finally(() => { settled = true; });
    await new Promise(r => setImmediate(r)); assert.equal(settled, false, 'the ACK must not overtake the held forward');
    release(); await first; await ack; assert.equal(settled, true);
  } finally { await f.close(); }
});
test('the public proactive surface exposes the guarded legacy acknowledgement only once, on the custody client', async () => {
  // Narrow bridge shape is owner-sensitive: the receiver-side retirement must not gain
  // a second top-level route. Source assertion so it fails without an Electron host.
  const source = await readFile(new URL('../preload.ts', import.meta.url), 'utf8');
  const topLevel = [...source.matchAll(/^\s{4}([a-zA-Z]+):/gmu)].map(m => m[1]);
  assert.equal(topLevel.filter(name => name === 'legacyAck').length, 0, 'no top-level legacyAck route');
  assert.equal([...source.matchAll(/\blegacyAck:/gu)].length, 1, 'exactly one legacyAck implementation');
  const custody = source.slice(source.indexOf('runNowRequests: {'), source.indexOf('occurrence: async'));
  assert.match(custody, /legacyAck: async \(\.\.\.args: unknown\[\]\) => \{ if \(args\.length !== 1\) throw new Error\('invalid_input'\); await runNowCall\('legacy_ack', args\[0\]\); \}/u);
});
