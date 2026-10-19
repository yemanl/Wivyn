import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActionResult, ActionDecision } from '@wivyn/contracts';
import { createActionDestination, createActionSession } from './destination-controller.js';

function deferred<T>() { let resolve!: (value: T) => void; let reject!: (reason?: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function action(id = '00000000-0000-4000-8000-000000000001', conversationId = '00000000-0000-4000-8000-000000000003'): ActionResult {
  return { status: 'proposed', reason: 'none', proposal: { schemaVersion: 1, proposalId: id, conversationId, operation: 'create_text', workspaceIdentity: 'workspace:1', path: 'duplicate.txt', parentIdentity: '1:2', baseline: null, content: '<inert>中文🙂\n', proposedDigest: 'a'.repeat(64), previewDigest: 'b'.repeat(64), proposalDigest: 'c'.repeat(64), preview: { before: null, after: '<inert>中文🙂\n', diff: '+<inert>中文🙂' }, createdAt: 1, expiresAt: 600001 } };
}
function fixture() {
  const reads: ReturnType<typeof deferred<ActionResult[]>>[] = [];
  const writes: { input: unknown; reply: ReturnType<typeof deferred<ActionResult>>; resume: boolean }[] = [];
  const client = {
    actions: async (_id: string) => { const reply = deferred<ActionResult[]>(); reads.push(reply); return reply.promise; },
    decide: async (input: ActionDecision) => { const reply = deferred<ActionResult>(); writes.push({ input, reply, resume: false }); return reply.promise; },
    resume: async (input: Omit<ActionDecision, 'decision'>) => { const reply = deferred<ActionResult>(); writes.push({ input, reply, resume: true }); return reply.promise; },
  };
  // Unit inputs below are already validated DTOs. Strict schema coverage is separate.
  const session = createActionSession(client, value => structuredClone(value as ActionResult));
  const values: unknown[] = [];
  const controller = () => createActionDestination(client, session, state => values.push(state));
  const view = controller(); view.connection(true);
  const open = async (result: ActionResult) => { const pending = view.open(result.proposal); reads.at(-1)!.resolve([result]); await pending; };
  return { reads, writes, client, session, controller, view, values, open };
}

test('only the exact full binding is selected among identical paths; missing/foreign/duplicate results fail closed', async () => {
  const f = fixture(), a = action(), b = action('00000000-0000-4000-8000-000000000002');
  const opening = f.view.open(b.proposal); f.reads[0]!.resolve([a, b]); await opening;
  assert.equal(f.view.state().result?.proposal.proposalId, b.proposal.proposalId); assert.equal(f.writes.length, 0);
  for (const rows of [[a], [b, b], [action(b.proposal.proposalId, '00000000-0000-4000-8000-000000000004')]]) {
    const read = f.view.open(b.proposal); assert.equal(f.view.state().result, null); f.reads.at(-1)!.resolve(rows); await read;
    assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.view.state().guarded, true);
    await f.view.mutate('approve'); assert.equal(f.writes.length, 0);
  }
});
test('reordered reads and stale failures cannot replace a newer destination or its enabled state', async () => {
  const f = fixture(), a = action(), b = action('00000000-0000-4000-8000-000000000002');
  const old = f.view.open(a.proposal), current = f.view.open(b.proposal);
  f.reads[1]!.resolve([a, b]); await current; f.reads[0]!.reject(new Error('raw private error')); await old;
  assert.equal(f.view.state().result?.proposal.proposalId, b.proposal.proposalId); assert.equal(f.view.state().guarded, false);
  const first = f.view.refresh(), second = f.view.refresh();
  f.reads[3]!.resolve([a, { ...b, status: 'denied', reason: 'user_denied' }]); await second;
  f.reads[2]!.resolve([a, b]); await first; assert.equal(f.view.state().result?.status, 'denied');
});
test('mutation captures exact digest; old reads cannot revive controls; unknown ACK reconciles with no resend', async () => {
  const f = fixture(), a = action(); await f.open(a);
  const old = f.view.refresh(); // pending pre-mutation read already guards the UI
  await f.view.mutate('approve'); assert.equal(f.writes.length, 0);
  f.reads[1]!.resolve([a]); await old;
  const write = f.view.mutate('approve'); await f.view.mutate('deny');
  assert.equal(f.writes.length, 1); assert.deepEqual(f.writes[0]!.input, { schemaVersion: 1, proposalId: a.proposal.proposalId, conversationId: a.proposal.conversationId, proposalDigest: a.proposal.proposalDigest, decision: 'approve' });
  f.writes[0]!.reply.reject(new Error('unknown')); await write;
  assert.equal(f.view.state().guarded, true); assert.equal(f.view.state().uncertain, true);
  f.reads.at(-1)!.reject(new Error('read failed')); await tick();
  assert.equal(f.view.state().guarded, true); assert.ok(f.session.operation(a.proposal));
  await f.view.mutate('approve'); assert.equal(f.writes.length, 1);
  const reconcile = f.view.refresh(); f.reads.at(-1)!.resolve([{ ...a, status: 'applied' }]); await reconcile;
  assert.equal(f.view.state().result?.status, 'applied'); assert.equal(f.session.operation(a.proposal), undefined); assert.equal(f.writes.length, 1);
});
test('session mutation invalidates a read in another mounted controller', async () => {
  const f = fixture(), a = action(); await f.open(a);
  const other = f.controller(); other.connection(true); const read = other.open(a.proposal);
  const write = f.view.mutate('deny'); f.reads[1]!.resolve([a]); await read;
  assert.equal(other.state().guarded, true);
  f.writes[0]!.reply.resolve({ ...a, status: 'denied', reason: 'user_denied' }); await write;
  for (const reply of f.reads.slice(2)) reply.resolve([{ ...a, status: 'denied', reason: 'user_denied' }]); await tick();
  assert.equal(other.state().result?.status, 'denied');
});
test('settlement after navigation cannot replace the newer preview; unmount preserves unresolved identity', async () => {
  const f = fixture(), a = action(), b = action('00000000-0000-4000-8000-000000000002'); await f.open(a);
  const write = f.view.mutate('approve'); const next = f.view.open(b.proposal); f.reads.at(-1)!.resolve([b]); await next;
  f.view.dispose(); f.writes[0]!.reply.reject(new Error('lost')); await write;
  const mounted = f.controller(); mounted.connection(true); const read = mounted.open(a.proposal);
  assert.equal(mounted.state().uncertain, true); assert.equal(mounted.state().result, null);
  f.reads.at(-1)!.resolve([{ ...a, status: 'applied' }]); await read;
  assert.equal(mounted.state().result?.status, 'applied'); assert.equal(f.writes.length, 1);
});
test('disconnect fences reads and mutations, keeps readable content, reconnect requires fresh read', async () => {
  const f = fixture(), a = action(); await f.open(a);
  const read = f.view.refresh(); f.view.connection(false); f.reads.at(-1)!.resolve([{ ...a, status: 'approved' }]); await read;
  assert.equal(f.view.state().result?.status, 'proposed'); assert.equal(f.view.state().guarded, true); assert.match(f.view.state().message, /last-confirmed/);
  await f.view.mutate('approve'); f.view.connection(true); await f.view.mutate('approve'); assert.equal(f.writes.length, 0);
  const fresh = f.view.refresh(); f.reads.at(-1)!.resolve([{ ...a, status: 'approved' }]); await fresh;
  const resumed = f.view.mutate('resume'); assert.equal(f.writes[0]!.resume, true);
  f.writes[0]!.reply.resolve({ ...a, status: 'applied' }); await resumed;
  f.reads.at(-1)!.resolve([{ ...a, status: 'applied' }]); await tick(); assert.equal(f.view.state().result?.status, 'applied');
});
test('immutable review replacement cannot enable decisions even with matching public UUIDs', async () => {
  const f = fixture(), a = action(); await f.open(a);
  const read = f.view.refresh(); f.reads.at(-1)!.resolve([{ ...a, proposal: { ...a.proposal, content: 'changed' } }]); await read;
  assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.view.state().result?.proposal.content, a.proposal.content);
  await f.view.mutate('approve'); assert.equal(f.writes.length, 0);
});
test('malformed mutation reply retains uncertainty until exact validated read', async () => {
  const f = fixture(), a = action(); await f.open(a); const write = f.view.mutate('deny');
  f.writes[0]!.reply.resolve(action('00000000-0000-4000-8000-000000000002')); await write;
  assert.equal(f.view.state().uncertain, true); assert.equal(f.view.state().guarded, true);
  f.reads.at(-1)!.resolve([{ ...a, status: 'denied', reason: 'user_denied' }]); await tick(); assert.equal(f.view.state().uncertain, false);
});

test('opening offline and reconnecting leaves an explicit same-target refresh available', async () => {
  const f = fixture(), a = action(); f.view.connection(false); await f.view.open(a.proposal);
  assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.reads.length, 0);
  f.view.connection(true); assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.reads.length, 0);
  const read = f.view.refresh(); f.reads.at(-1)!.resolve([a]); await read;
  assert.equal(f.view.state().phase, 'ready'); assert.equal(f.writes.length, 0);
});

test('recorded consent ACK survives failed freshness read and remount while resume remains guarded', async () => {
  const f = fixture(), a = action(); await f.open(a); const write = f.view.mutate('approve');
  f.writes[0]!.reply.resolve({ ...a, status: 'approved' }); await write;
  f.reads.at(-1)!.reject(new Error('freshness failure')); await tick();
  assert.equal(f.view.state().result?.status, 'approved'); assert.equal(f.view.state().guarded, true); assert.equal(f.view.state().uncertain, false);
  f.view.dispose(); const remounted = f.controller(); remounted.connection(true); const read = remounted.open(a.proposal);
  assert.equal(remounted.state().result?.status, 'approved'); await remounted.mutate('resume'); assert.equal(f.writes.length, 1);
  f.reads.at(-1)!.resolve([{ ...a, status: 'approved' }]); await read; assert.equal(remounted.state().guarded, false);
});

test('a list beyond the existing 128-proposal bound is unavailable without a substitute', async () => {
  const f = fixture(), a = action(); const read = f.view.open(a.proposal); f.reads[0]!.resolve(Array.from({ length: 129 }, () => a)); await read;
  assert.equal(f.view.state().result, null); assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.writes.length, 0);
});

test('a captured callback from another displayed proposal cannot decide the newer destination', async () => {
  const f = fixture(), a = action(), b = action('00000000-0000-4000-8000-000000000002'); await f.open(a);
  await f.open(b); await f.view.mutate('approve', a.proposal); await f.view.mutate('resume', a.proposal);
  assert.equal(f.writes.length, 0); assert.equal(f.view.state().result?.proposal.proposalId, b.proposal.proposalId);
});

test('one view’s reconciliation cannot enable an older general-list callback or regress another read', async () => {
  const f = fixture(), a = action(); await f.open(a);
  const second = f.controller(); second.connection(true); const pending = second.open(a.proposal);
  const fresh = f.view.refresh(); f.reads.at(-1)!.resolve([{ ...a, status: 'applied' }]); await fresh;
  f.reads[1]!.resolve([a]); await pending;
  assert.equal(second.state().phase, 'unavailable'); assert.equal(f.session.guarded(a), true);
  await f.session.mutate(a, 'approve'); assert.equal(f.writes.length, 0);
});

test('a regressed read cannot revoke a recorded approval ACK or restore proposed controls', async () => {
  const f = fixture(), a = action(); await f.open(a); const write = f.view.mutate('approve');
  f.writes[0]!.reply.resolve({ ...a, status: 'approved' }); await write;
  f.reads.at(-1)!.resolve([a]); await tick();
  assert.equal(f.view.state().phase, 'unavailable'); assert.equal(f.view.state().result?.status, 'approved');
  assert.equal(f.view.state().guarded, true); await f.view.mutate('approve'); assert.equal(f.writes.length, 1);
});
