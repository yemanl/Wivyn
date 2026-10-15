import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createModels } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { Harness, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { ACTION_LIMITS, ActionDecisionSchema, ActionError, validateState, preview } from './domain.js';
import type { ActionDurablePort, ActionInput, ActionResult, ActionState } from './domain.js';
import { createActionFilesystem } from './filesystem.js';
import type { ActionFilesystem, WorkspaceGrant } from './filesystem.js';
import { createActionService } from './service.js';
import { ActionsDoc, createActionStore } from './store.js';

const code = (expected: string) => (e: unknown) => e instanceof ActionError && e.code === expected;
const decision = (r: ActionResult, choice: 'approve' | 'deny' = 'approve') => ({ schemaVersion: 1, proposalId: r.proposal.proposalId,
  conversationId: r.proposal.conversationId, proposalDigest: r.proposal.proposalDigest, decision: choice });
const input = (path = 'note.txt', content = 'Hello 世界\n', operation: ActionInput['operation'] = 'create_text') => ({ path, content, operation });
function fakeStore() {
  let state: ActionState = { records: [] };
  const port: ActionDurablePort = { async transaction(change) { const copy = validateState(structuredClone(state)); const result = change(copy); state = validateState(copy); return structuredClone(result); } };
  return { port, snapshot: () => structuredClone(state) };
}
async function fixture(t: TestContext, native = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-actions-')));
  const root = join(directory, 'workspace'); const dataDirectory = join(directory, 'data');
  await mkdir(root); await mkdir(dataDirectory);
  const stat = await lstat(root);
  let grant: WorkspaceGrant | undefined = { root, identity: `${root}:${stat.dev}:${stat.ino}` };
  const fs = createActionFilesystem({ currentGrant: async () => grant, dataDirectory });
  const memory = fakeStore(); let harness: Harness | undefined;
  const open = async () => Harness.open(await openNodeSqliteStorage(join(dataDirectory, 'session.sqlite')), { models: createModels(), registry: createRegistry(), onReport: () => {} }, ctx);
  if (native) harness = await open();
  const port: ActionDurablePort = { transaction: change => (harness ? createActionStore(harness) : memory.port).transaction(change) };
  let clock = 1_000_000;
  const service = (files: ActionFilesystem = fs, durable = port) => createActionService(durable, files, () => clock);
  const conversationId = randomUUID();
  const s = service();
  t.after(async () => { await harness?.close(ctx); await rm(directory, { recursive: true, force: true }); });
  return { root, dataDirectory, directory, fs, port, s, service, conversationId, memory,
    advance: () => { clock += ACTION_LIMITS.lifetimeMs; },
    revoke: () => { grant = undefined; }, setGrant: (g: WorkspaceGrant) => { grant = g; },
    async reopen() { assert.ok(harness); await harness.close(ctx); harness = await open(); },
    get harness() { return harness!; },
    propose: (args = input(), key: string = randomUUID()) => s.propose(conversationId, key, args),
    execute: (r: ActionResult) => s.execute(r.proposal.proposalId, conversationId),
  };
}

for (const native of [false, true]) test(`exact approval, create/replace, Unicode/BOM, immutable retry and restart (native=${native})`, async t => {
  const f = await fixture(t, native);
  const r = await f.propose(input('note.txt', '\ufeffHello 世界\n'), 'first');
  assert.equal(r.status, 'proposed');
  await assert.rejects(readFile(join(f.root, 'note.txt')), { code: 'ENOENT' });
  await assert.rejects(f.execute(r), code('approval_required'));
  assert.equal(r.proposal.baseline, null);
  assert.equal(r.proposal.preview.before, null);
  assert.equal(r.proposal.preview.after, '\ufeffHello 世界\n');
  await assert.rejects(f.s.decide({ ...decision(r), proposalDigest: '0'.repeat(64) }), code('conflict'));
  await assert.rejects(f.s.decide({ ...decision(r), conversationId: randomUUID() }), code('not_found'));
  await assert.rejects(f.s.decide({ ...decision(r), content: 'altered' }), code('invalid_request'));
  const approved = await f.s.decide(decision(r));
  assert.equal(approved.status, 'approved');
  assert.equal((await f.s.decide(decision(r, 'deny'))).status, 'approved', 'first decision wins');
  if (native) await f.reopen();
  assert.equal((await f.execute(r)).status, 'applied');
  const appliedStat = await lstat(join(f.root, 'note.txt'));
  assert.equal((await f.execute(r)).status, 'applied');
  assert.equal((await lstat(join(f.root, 'note.txt'))).ino, appliedStat.ino);
  assert.equal((await lstat(join(f.root, 'note.txt'))).nlink, 1);
  const replace = await f.propose(input('note.txt', 'Changed\nwithout newline', 'replace_text'));
  assert.equal(replace.proposal.preview.before, '\ufeffHello 世界\n');
  assert.match(replace.proposal.preview.diff, /No newline at end of file/);
  await f.s.decide(decision(replace));
  const race = await Promise.all([f.execute(replace), f.execute(replace)]);
  assert.ok(race.some(x => x.status === 'applied'));
  assert.equal(await readFile(join(f.root, 'note.txt'), 'utf8'), 'Changed\nwithout newline');
  if (native) await f.reopen();
  const retry = await f.propose(input('note.txt', '\ufeffHello 世界\n'), 'first');
  assert.equal(retry.status, 'applied');
  assert.equal(retry.proposal.proposalId, r.proposal.proposalId);
  await assert.rejects(f.propose(input('note.txt', 'different'), 'first'), code('conflict'));
  retry.proposal.content = 'caller mutation';
  assert.equal((await f.s.get(r.proposal.proposalId, f.conversationId)).proposal.content, '\ufeffHello 世界\n');
});

test('denial, expired proposal and expired approval never write', async t => {
  const f = await fixture(t);
  const denied = await f.propose();
  assert.equal((await f.s.decide(decision(denied, 'deny'))).status, 'denied');
  assert.equal((await f.s.decide(decision(denied))).status, 'denied');
  assert.equal((await f.execute(denied)).status, 'denied');
  const expired = await f.propose(input('expired.txt'));
  const approved = await f.propose(input('approved.txt'));
  await f.s.decide(decision(approved)); f.advance();
  assert.equal((await f.s.decide(decision(expired))).reason, 'expired');
  assert.equal((await f.execute(approved)).reason, 'expired');
  await assert.rejects(readFile(join(f.root, 'note.txt')), { code: 'ENOENT' });
});

for (const operation of ['create_text', 'replace_text'] as const) test(`changed baseline rejects ${operation}, including same-content inode replacement`, async t => {
  const f = await fixture(t);
  if (operation === 'replace_text') await writeFile(join(f.root, 'note.txt'), 'before');
  const r = await f.propose(input('note.txt', 'after', operation));
  await f.s.decide(decision(r));
  if (operation === 'replace_text') {
    await rename(join(f.root, 'note.txt'), join(f.root, 'original.txt'));
    await writeFile(join(f.root, 'note.txt'), 'before');
  } else await writeFile(join(f.root, 'note.txt'), 'external');
  assert.equal((await f.execute(r)).status, 'stale');
  assert.equal(await readFile(join(f.root, 'note.txt'), 'utf8'), operation === 'replace_text' ? 'before' : 'external');
});

test('revoked grant, changed root and changed parent fail closed', async t => {
  const f = await fixture(t);
  const r = await f.propose(); await f.s.decide(decision(r)); f.revoke();
  assert.equal((await f.execute(r)).reason, 'policy_denied');
  const g = await fixture(t);
  await mkdir(join(g.root, 'nested'));
  const p = await g.propose(input('nested/a.txt')); await g.s.decide(decision(p));
  await rename(join(g.root, 'nested'), join(g.root, 'old')); await mkdir(join(g.root, 'nested'));
  assert.equal((await g.execute(p)).status, 'stale');
  const h = await fixture(t);
  const q = await h.propose(); await h.s.decide(decision(q));
  await rename(h.root, h.root + '-old'); await mkdir(h.root);
  assert.equal((await h.execute(q)).reason, 'policy_denied');
});

for (const path of ['../escape.txt', '/tmp/escape.txt', '.', 'a//b', 'a/../b', 'a\\b', 'a:b', '%2e%2e/a', 'a\u0000b', '.env', '.hidden/a', 'Secrets.txt', 'id_rsa', 'safe/passwords.txt', 'data.sqlite-wal', 'data.db-journal', 'private.key', 'a.', 'a ', 'a/']) {
  test(`deny adversarial path ${JSON.stringify(path)}`, async t => {
    const f = await fixture(t);
    await assert.rejects(f.propose(input(path)), code('policy_denied'));
    assert.equal(f.memory.snapshot().records.length, 0);
  });
}

test('symlink root, file and directory, hardlink and unauthorized data root are denied', async t => {
  const f = await fixture(t);
  await writeFile(join(f.directory, 'outside.txt'), 'outside');
  await symlink(join(f.directory, 'outside.txt'), join(f.root, 'linked.txt'));
  await symlink(f.directory, join(f.root, 'linked-dir'));
  await link(join(f.directory, 'outside.txt'), join(f.root, 'hard.txt'));
  await assert.rejects(f.propose(input('linked.txt', 'x', 'replace_text')), code('policy_denied'));
  await assert.rejects(f.propose(input('linked-dir/new.txt')), code('policy_denied'));
  await assert.rejects(f.propose(input('hard.txt', 'x', 'replace_text')), code('policy_denied'));
  const st = await lstat(f.dataDirectory);
  f.setGrant({ root: f.dataDirectory, identity: `${f.dataDirectory}:${st.dev}:${st.ino}` });
  await assert.rejects(f.propose(), code('policy_denied'));
  await symlink(f.root, join(f.directory, 'alias'));
  f.setGrant({ root: join(f.directory, 'alias'), identity: 'fabricated' });
  await assert.rejects(f.propose(), code('policy_denied'));
  assert.equal(await readFile(join(f.directory, 'outside.txt'), 'utf8'), 'outside');
});

test('binary, invalid UTF-8, lone surrogates and size limits reject; exact byte boundary succeeds', async t => {
  const f = await fixture(t);
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0]), Buffer.alloc(ACTION_LIMITS.bytes + 1, 65)]) {
    await writeFile(join(f.root, 'note.txt'), bytes);
    await assert.rejects(f.propose(input('note.txt', 'x', 'replace_text')), code('policy_denied'));
  }
  for (const content of ['\u0000', '\ud800', '界'.repeat(3_000)]) await assert.rejects(f.propose(input('new.txt', content)), code('policy_denied'));
  const r = await f.propose(input('new.txt', 'A'.repeat(ACTION_LIMITS.bytes)));
  assert.equal(r.proposal.content.length, ACTION_LIMITS.bytes);
  await assert.rejects(f.propose({ ...input(), approve: true } as ActionInput), code('invalid_request'));
});

test('deterministic full replacement previews preserve empty files, CRLF, BOM and newline state', () => {
  assert.equal(preview('a', '', '').diff, '--- a\n+++ a\n');
  const a = preview('a', 'a\r\nb', '\ufeffa\n');
  assert.equal(a.before, 'a\r\nb'); assert.equal(a.after, '\ufeffa\n');
  assert.equal(a.diff, '--- a\n+++ a\n@@ -1,2 +1,1 @@\n-a\r\n-b\n\\ No newline at end of file\n+\ufeffa\n');
  assert.deepEqual(preview('a', 'a\r\nb', '\ufeffa\n'), a);
});

test('in-flight execution is claimed once even across service adapters; decisions cannot alter it', async t => {
  const f = await fixture(t, true); const r = await f.propose(); await f.s.decide(decision(r));
  let unblock!: () => void; let reached!: () => void;
  const barrier = new Promise<void>(resolve => { unblock = resolve; });
  const entered = new Promise<void>(resolve => { reached = resolve; });
  let stages = 0;
  const s = f.service({ ...f.fs, async stage(p) { stages++; reached(); await barrier; return f.fs.stage(p); } });
  const first = s.execute(r.proposal.proposalId, f.conversationId);
  await entered;
  assert.equal((await f.execute(r)).status, 'executing');
  assert.equal((await f.s.decide(decision(r, 'deny'))).status, 'executing');
  unblock(); assert.equal((await first).status, 'applied'); assert.equal(stages, 1);
});

for (const phase of ['intent', 'staged', 'published', 'foreign-identical'] as const) test(`real SQLite restart after ${phase}: reconcile without reissuing mutation`, async t => {
  const f = await fixture(t, true);
  const r = await f.propose(); await f.s.decide(decision(r));
  const p = r.proposal;
  await f.port.transaction(s => { s.records[0]!.result.status = 'executing'; });
  if (phase !== 'intent') {
    const stagedIdentity = await f.fs.stage(p);
    await f.port.transaction(s => { s.records[0]!.stagedIdentity = stagedIdentity; });
    if (phase === 'published') await f.fs.publish(p, stagedIdentity, () => {});
    if (phase === 'foreign-identical') await writeFile(join(f.root, p.path), p.content);
  }
  await f.reopen();
  const recovered = f.service({ ...f.fs, async stage() { assert.fail('Recovery must not stage a write'); }, async publish() { assert.fail('Recovery must not publish'); } });
  assert.equal((await recovered.pendingRecovery()).length, 1);
  const result = await recovered.reconcile(p.proposalId, f.conversationId);
  assert.equal(result.status, phase === 'published' ? 'applied' : 'uncertain');
  assert.equal((await recovered.execute(p.proposalId, f.conversationId)).status, result.status);
  await f.reopen();
  assert.equal((await f.s.get(p.proposalId, f.conversationId)).status, result.status);
  if (phase === 'intent' || phase === 'staged') await assert.rejects(readFile(join(f.root, p.path)), { code: 'ENOENT' });
});

test('publication interruption and lost final commit produce durable uncertainty, no duplicate write', async t => {
  const f = await fixture(t, true);
  const r = await f.propose(); await f.s.decide(decision(r));
  let publishes = 0;
  const s = f.service({ ...f.fs, async publish(p, identity, begin) { publishes++; await f.fs.publish(p, identity, begin); throw new Error('PRIVATE_ERROR /private/path'); } });
  const result = await s.execute(r.proposal.proposalId, f.conversationId);
  assert.equal(result.status, 'uncertain'); assert.doesNotMatch(JSON.stringify(result), /PRIVATE_ERROR/);
  await f.reopen();
  assert.equal((await f.execute(r)).status, 'uncertain'); assert.equal(publishes, 1);
  assert.equal(await readFile(join(f.root, r.proposal.path), 'utf8'), r.proposal.content);
  const g = await fixture(t, true); const q = await g.propose(); await g.s.decide(decision(q));
  let committedWrite = false;
  const files = { ...g.fs, async publish(p: Parameters<ActionFilesystem['publish']>[0], identity: string, begin: () => void) { await g.fs.publish(p, identity, begin); committedWrite = true; } };
  const port: ActionDurablePort = { async transaction(change) { if (committedWrite) throw new Error('PRIVATE_COMMIT_ERROR'); return g.port.transaction(change); } };
  await assert.rejects(g.service(files, port).execute(q.proposal.proposalId, g.conversationId), /PRIVATE_COMMIT_ERROR/);
  await g.reopen();
  assert.equal((await g.s.reconcile(q.proposal.proposalId, g.conversationId)).reason, 'observed_after_restart');
});

test('last pre-publication policy recheck rejects changed target; definite staging failure is redacted', async t => {
  const f = await fixture(t);
  const r = await f.propose(); await f.s.decide(decision(r));
  const s = f.service({ ...f.fs, async stage(p) { const identity = await f.fs.stage(p); await writeFile(join(f.root, p.path), 'external'); return identity; } });
  assert.equal((await s.execute(r.proposal.proposalId, f.conversationId)).status, 'stale');
  assert.equal(await readFile(join(f.root, r.proposal.path), 'utf8'), 'external');
  const g = await fixture(t); const q = await g.propose(); await g.s.decide(decision(q));
  const failed = await g.service({ ...g.fs, async stage() { throw new Error('PRIVATE_IO_ERROR'); } }).execute(q.proposal.proposalId, g.conversationId);
  assert.equal(failed.status, 'failed'); assert.equal(failed.reason, 'io_failure');
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_IO_ERROR/);
});

test('native document corruption fails closed; transaction rollback prevents authorization', async t => {
  const f = await fixture(t, true);
  const r = await f.propose();
  await assert.rejects(f.port.transaction(s => { s.records[0]!.result.status = 'approved'; }), code('corrupt_store'));
  assert.equal((await f.s.get(r.proposal.proposalId, f.conversationId)).status, 'proposed');
  await f.harness.commit(async tx => { const s = await tx.doc(ActionsDoc); s.records[0]!.result.proposal.content = 'tampered'; }, ctx);
  await assert.rejects(f.s.get(r.proposal.proposalId, f.conversationId), code('corrupt_store'));
});

test('strict decision schema roundtrips; bounded durable capacity refuses without eviction', async t => {
  const f = await fixture(t);
  const r = await f.propose(); assert.deepEqual(ActionDecisionSchema.parse(JSON.parse(JSON.stringify(decision(r)))), decision(r));
  for (let i = 1; i < ACTION_LIMITS.proposals; i++) await f.propose(input(`note-${i}.txt`));
  await assert.rejects(f.propose(input('last.txt')), code('capacity'));
  assert.equal((await f.s.get(r.proposal.proposalId, f.conversationId)).status, 'proposed');
});

test('tampered staging bytes cannot publish under an exact approval; expiry is checked at mutation boundary', async t => {
  const f = await fixture(t); const r = await f.propose(); await f.s.decide(decision(r));
  const files: ActionFilesystem = { ...f.fs, async stage(p) {
    const identity = await f.fs.stage(p);
    await writeFile(join(f.root, `.wivyn-action-${p.proposalId}.tmp`), 'unapproved content');
    return identity;
  } };
  assert.equal((await f.service(files).execute(r.proposal.proposalId, f.conversationId)).reason, 'policy_denied');
  await assert.rejects(readFile(join(f.root, r.proposal.path)), { code: 'ENOENT' });
  const g = await fixture(t); const q = await g.propose(); await g.s.decide(decision(q));
  const late: ActionFilesystem = { ...g.fs, async publish(p, id, begin) { return g.fs.publish(p, id, () => { g.advance(); begin(); }); } };
  assert.equal((await g.service(late).execute(q.proposal.proposalId, g.conversationId)).reason, 'expired');
  await assert.rejects(readFile(join(g.root, q.proposal.path)), { code: 'ENOENT' });
});

test('committed intent with lost ACK causes no mutation; restart requires uncertain manual resolution', async t => {
  const f = await fixture(t, true); const r = await f.propose(); await f.s.decide(decision(r));
  let loseAck = true;
  const durable: ActionDurablePort = { async transaction(change) {
    const value = await f.port.transaction(change);
    if (loseAck) { loseAck = false; throw new ActionError('store_unavailable'); }
    return value;
  } };
  await assert.rejects(f.service(f.fs, durable).execute(r.proposal.proposalId, f.conversationId), code('store_unavailable'));
  await assert.rejects(readFile(join(f.root, r.proposal.path)), { code: 'ENOENT' });
  await f.reopen();
  assert.equal((await f.s.reconcile(r.proposal.proposalId, f.conversationId)).status, 'uncertain');
  assert.equal((await f.execute(r)).status, 'uncertain');
});

test('unsupported Windows platform and fabricated grant identity reject before proposal admission', async t => {
  const f = await fixture(t);
  f.setGrant({ root: f.root, identity: 'model-fabricated-root' });
  await assert.rejects(f.propose(), code('policy_denied'));
  const stat = await lstat(f.root);
  f.setGrant({ root: f.root, identity: `${f.root}:${stat.dev}:${stat.ino}` });
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    await assert.rejects(f.propose(), code('policy_denied'));
  } finally { Object.defineProperty(process, 'platform', descriptor); }
  assert.equal(f.memory.snapshot().records.length, 0);
});

test('bounded review projection remains conversation-scoped and detached from durable state', async t => {
  const f = await fixture(t, true); const r = await f.propose();
  assert.deepEqual(await f.s.list(randomUUID()), []);
  const items = await f.s.list(f.conversationId);
  assert.equal(items.length, 1); items[0]!.proposal.content = 'altered view';
  assert.equal((await f.s.get(r.proposal.proposalId, f.conversationId)).proposal.content, r.proposal.content);
  await assert.rejects(f.s.list('not-a-uuid'), code('invalid_request'));
});

test('new files are private, replacement preserves normal mode, privileged files and staging symlinks reject', async t => {
  const f = await fixture(t); const created = await f.propose(); await f.s.decide(decision(created)); await f.execute(created);
  assert.equal((await lstat(join(f.root, 'note.txt'))).mode & 0o777, 0o600);
  await chmod(join(f.root, 'note.txt'), 0o750);
  const replacement = await f.propose(input('note.txt', 'new', 'replace_text'));
  await f.s.decide(decision(replacement)); assert.equal((await f.execute(replacement)).status, 'applied');
  assert.equal((await lstat(join(f.root, 'note.txt'))).mode & 0o777, 0o750);
  await chmod(join(f.root, 'note.txt'), 0o4750);
  await assert.rejects(f.propose(input('note.txt', 'no', 'replace_text')), code('policy_denied'));
  const r = await f.propose(input('safe.txt')); await f.s.decide(decision(r));
  const outside = join(f.directory, 'outside.txt'); await writeFile(outside, 'unchanged');
  await symlink(outside, join(f.root, `.wivyn-action-${r.proposal.proposalId}.tmp`));
  assert.equal((await f.execute(r)).status, 'failed');
  assert.equal(await readFile(outside, 'utf8'), 'unchanged');
  await assert.rejects(readFile(join(f.root, 'safe.txt')), { code: 'ENOENT' });
});
