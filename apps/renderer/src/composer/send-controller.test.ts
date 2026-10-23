import assert from 'node:assert/strict';
import test from 'node:test';
import type { Submission, Snapshot } from '@wivyn/contracts';
import { sendsOnEnter } from './keys';
import { SendController, type SendPort } from './send-controller';

const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];

type Outcome = Snapshot['requests'][number]['outcome'];

/** A fake Main: journals each submission before admission, can lose the reply after either step, and answers cancels. */
function host() {
  const saved: Submission[] = [];
  let journal: Submission | null = null;
  const sent: Submission[] = [];
  const cancels: { conversationId: string; requestId: string }[] = [];
  const outcomes = new Map<string, Outcome>();
  let next: 'ok' | 'lose_after_journal' | 'lose_after_save' | 'reject_before_journal' = 'ok';
  let cancelNext: 'ok' | 'lose' | 'answered_race' | 'pending_reply' | 'hang' = 'ok';
  let readsFail = false;
  let releaseHang: (() => void) | undefined;
  const port: SendPort = {
    submitMessage: async input => {
      sent.push(input);
      const mode = next;
      next = 'ok';
      if (mode === 'reject_before_journal') throw new Error("Error invoking remote method 'wivyn:submit': Error: agent_not_configured");
      journal = input;
      if (mode === 'lose_after_journal') throw new Error('runtime_unavailable');
      saved.push(input);
      if (mode === 'lose_after_save') throw new Error('runtime_unavailable');
      journal = null;
      return { schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true };
    },
    getConversation: async id => {
      if (readsFail) throw new Error('runtime_unavailable');
      // As in Main, a snapshot holding the journaled request clears the journal entry.
      if (journal && saved.some(s => s.requestId === journal!.requestId)) journal = null;
      return {
        snapshot: {
          schemaVersion: 1, conversationId: id as Submission['conversationId'],
          requests: saved.filter(s => s.conversationId === id).map(s => ({ requestId: s.requestId, message: s.message, durable: true as const, outcome: outcomes.get(s.requestId) ?? { status: 'pending' as const } })),
          progress: { durable: false, observedAt: new Date().toISOString(), agent: 'ready', state: 'idle' },
        },
        pending: journal?.conversationId === id ? journal : null,
      };
    },
    cancelTurn: async input => {
      cancels.push(input);
      const mode = cancelNext;
      if (mode === 'hang') return new Promise<{ status: 'cancelled' }>(resolve => { releaseHang = () => resolve({ status: 'cancelled' }); });
      if (mode === 'lose') throw new Error("Error invoking remote method 'wivyn:turn_cancel': Error: runtime_unavailable");
      if (mode === 'answered_race') { outcomes.set(input.requestId, { status: 'answered', answer: 'Deterministic answer.' }); return { status: 'answered' as const }; }
      if (mode === 'pending_reply') return { status: 'pending' as const };
      outcomes.set(input.requestId, { status: 'cancelled', partial: '' });
      return { status: 'cancelled' as const };
    },
  };
  return {
    port, sent, saved, cancels,
    setNext: (mode: typeof next) => { next = mode; },
    setReadsFail: (fail: boolean) => { readsFail = fail; },
    setCancelNext: (mode: typeof cancelNext) => { cancelNext = mode; },
    settle: (requestId: string, outcome: Outcome) => { outcomes.set(requestId, outcome); },
    releaseHang: () => releaseHang?.(),
  };
}

const controller = (port: SendPort) => { let n = 0; return new SendController(port, () => {}, () => ids[n++]!); };

test('a lost reply is retried only after a snapshot shows it journaled, with the same request ID and text', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, '  帮我整理笔记  ');
  h.setReadsFail(true);
  h.setNext('lose_after_journal');
  await c.send(a);
  assert.equal(c.get(a).phase.kind, 'checking'); // no snapshot yet: nothing decided, nothing resent
  c.setDraft(a, 'changed'); // locked while unresolved
  await c.send(a);
  assert.equal(h.sent.length, 1);

  h.setReadsFail(false);
  await c.check(a);
  assert.equal(c.get(a).phase.kind, 'unresolved');
  await c.retry(a);
  assert.deepEqual(h.sent[1], h.sent[0]);
  assert.equal(h.sent[0]!.message, '帮我整理笔记');
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
});

test('a lost reply for a saved message clears the draft without sending again', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  h.setNext('lose_after_save');
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  assert.equal(h.sent.length, 1);
});

test('a message confirmed not saved keeps an editable draft, and the next send uses a new ID', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  h.setNext('reject_before_journal');
  await c.send(a);
  assert.deepEqual(c.get(a).phase, { kind: 'not_sent', reason: 'agent_not_configured' });
  c.setDraft(a, 'hello again');
  await c.send(a);
  assert.notEqual(h.sent[1]!.requestId, h.sent[0]!.requestId);
  assert.equal(h.saved.length, 1);
});

test('drafts are per conversation, and a journaled submission comes back after relaunch', async () => {
  const h = host();
  const before = controller(h.port);
  before.setDraft(a, 'for a');
  before.setDraft(b, 'for b');
  h.setReadsFail(true);
  h.setNext('lose_after_journal');
  await before.send(a);
  assert.equal(before.get(b).draft, 'for b');

  h.setReadsFail(false);
  const after = controller(h.port); // a new window: only Main's journal survived
  await after.restore(a);
  await after.restore(b);
  assert.deepEqual(after.get(a), { draft: 'for a', phase: { kind: 'unresolved', submission: h.sent[0] } });
  assert.equal(after.get(b).phase.kind, 'idle');
});

test('stop cancels the outstanding turn; the draft stays editable and sends stay allowed', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  c.setDraft(a, 'draft while working');
  await c.stop(a, h.sent[0]!.requestId);
  assert.deepEqual(c.get(a), { draft: 'draft while working', phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: h.sent[1], quiet: undefined, stopping: undefined });
  assert.notEqual(h.sent[1]!.requestId, h.sent[0]!.requestId);
});

test('a lost stop reply is re-checked by the same request ID and never guessed', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  h.setCancelNext('lose');
  await c.stop(a, h.sent[0]!.requestId);
  assert.deepEqual(c.get(a).stopping, { requestId: h.sent[0]!.requestId, verify: true });
  await c.checkStop(a); // the snapshot still reads pending: decides nothing
  assert.deepEqual(c.get(a).stopping, { requestId: h.sent[0]!.requestId, verify: true });
  h.settle(h.sent[0]!.requestId, { status: 'cancelled', partial: '' });
  await c.checkStop(a);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
});

test('a stop racing a finished turn reports the finished state instead of stopping it', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  h.setCancelNext('answered_race');
  await c.stop(a, h.sent[0]!.requestId);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
});

test('a second stop while one is in flight is ignored', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  h.setCancelNext('hang');
  const first = c.stop(a, h.sent[0]!.requestId);
  await c.stop(a, h.sent[0]!.requestId);
  assert.equal(h.cancels.length, 1);
  h.releaseHang();
  await first;
  assert.equal(c.get(a).quiet, true);
});

test('Enter never sends while an input method is composing', () => {
  const enter = { key: 'Enter', shiftKey: false, keyCode: 13, isComposing: false };
  assert.equal(sendsOnEnter(enter, false), true);
  assert.equal(sendsOnEnter({ ...enter, shiftKey: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, isComposing: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, keyCode: 229 }, false), false);
  assert.equal(sendsOnEnter(enter, true), false);
});
