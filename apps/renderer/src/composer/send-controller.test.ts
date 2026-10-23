import assert from 'node:assert/strict';
import test from 'node:test';
import type { Submission } from '@wivyn/contracts';
import { sendsOnEnter } from './keys';
import { SendController, type SendPort } from './send-controller';

const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];

/** A fake Main: journals each submission before admission, and can lose the reply after either step. */
function host() {
  const saved: Submission[] = [];
  let journal: Submission | null = null;
  const sent: Submission[] = [];
  let next: 'ok' | 'lose_after_journal' | 'lose_after_save' | 'reject_before_journal' = 'ok';
  let readsFail = false;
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
          requests: saved.filter(s => s.conversationId === id).map(s => ({ requestId: s.requestId, message: s.message, durable: true as const, outcome: { status: 'pending' as const } })),
          progress: { durable: false, observedAt: new Date().toISOString(), agent: 'ready', state: 'idle' },
        },
        pending: journal?.conversationId === id ? journal : null,
      };
    },
  };
  return { port, sent, saved, setNext: (mode: typeof next) => { next = mode; }, setReadsFail: (fail: boolean) => { readsFail = fail; } };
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
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' } });
});

test('a lost reply for a saved message clears the draft without sending again', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  h.setNext('lose_after_save');
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', phase: { kind: 'idle' } });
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

test('Enter never sends while an input method is composing', () => {
  const enter = { key: 'Enter', shiftKey: false, keyCode: 13, isComposing: false };
  assert.equal(sendsOnEnter(enter, false), true);
  assert.equal(sendsOnEnter({ ...enter, shiftKey: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, isComposing: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, keyCode: 229 }, false), false);
  assert.equal(sendsOnEnter(enter, true), false);
});
