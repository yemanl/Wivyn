import assert from 'node:assert/strict';
import test from 'node:test';
import type { Admission, Submission, Turn } from '@wivyn/accord';
import { sendsOnEnter } from './keys';
import { SendController, type SendPort } from './send-controller';

const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];

type Outcome = Turn['status'];

/** A fake Heartwood: admits a request ID once, can lose the reply before or after saving, and answers cancels. */
function host() {
  const saved: Submission[] = [];
  const sent: Submission[] = [];
  const cancels: { conversationId: string; requestId: string }[] = [];
  const outcomes = new Map<string, Outcome>();
  let next: 'ok' | 'lose_before_save' | 'lose_after_save' | 'refuse' = 'ok';
  let cancelNext: 'ok' | 'lose' | 'answered_race' | 'pending_reply' | 'hang' = 'ok';
  let readsFail = false;
  let releaseHang: (() => void) | undefined;
  const cancelled = (requestId: string, status: 'cancelled' | 'answered' | 'pending') => ({ requestId, outcome: { status } });
  const port: SendPort = {
    submit: async raw => {
      const input = raw as Submission;
      sent.push(input);
      const mode = next;
      next = 'ok';
      if (mode === 'refuse') throw new Error('agent_not_configured');
      if (mode === 'lose_before_save') throw new Error('runtime_unavailable');
      if (!saved.some(s => s.requestId === input.requestId)) saved.push(input);
      if (mode === 'lose_after_save') throw new Error('runtime_unavailable');
      return { schemaVersion: 1, conversationId: input.conversationId, requestId: input.requestId, durable: true } satisfies Admission;
    },
    snapshot: async ({ conversationId: id }) => {
      if (readsFail) throw new Error('runtime_unavailable');
      return {
        schemaVersion: 2, conversationId: id as Submission['conversationId'],
        turns: saved.filter(s => s.conversationId === id).map(s => ({ requestId: s.requestId, message: s.message, status: outcomes.get(s.requestId) ?? 'pending' })),
        items: [], page: { before: null },
        progress: { durable: false, observedAt: new Date().toISOString(), agent: 'ready', state: 'idle' },
      } as Awaited<ReturnType<SendPort['snapshot']>>;
    },
    cancel: async input => {
      cancels.push(input);
      const mode = cancelNext;
      if (mode === 'hang') return new Promise(resolve => { releaseHang = () => resolve(cancelled(input.requestId, 'cancelled')); });
      if (mode === 'lose') throw new Error('runtime_unavailable');
      if (mode === 'answered_race') { outcomes.set(input.requestId, 'answered'); return cancelled(input.requestId, 'answered'); }
      if (mode === 'pending_reply') return cancelled(input.requestId, 'pending');
      outcomes.set(input.requestId, 'cancelled');
      return cancelled(input.requestId, 'cancelled');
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

test('a lost reply is resent only after a snapshot shows it unsaved, with the same request ID and text', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, '  帮我整理笔记  ');
  h.setReadsFail(true);
  h.setNext('lose_before_save');
  await c.send(a);
  assert.equal(c.get(a).phase.kind, 'checking'); // no snapshot yet: nothing decided, nothing resent
  c.setDraft(a, 'changed'); // locked while unknown
  await c.send(a);
  assert.equal(h.sent.length, 1);

  h.setReadsFail(false);
  await c.check(a);
  assert.equal(c.get(a).phase.kind, 'unresolved');
  await c.retry(a);
  assert.deepEqual(h.sent[1], h.sent[0]);
  assert.equal(h.sent[0]!.message, '帮我整理笔记');
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  assert.equal(h.saved.length, 1);
});

test('a lost reply for a saved message clears the draft without sending again', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  h.setNext('lose_after_save');
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  assert.equal(h.sent.length, 1);
});

test('a message sent in place of the draft, such as starting a plan, leaves the draft as it was', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, '顺便看看摘要');
  await c.send(a, '按计划执行');
  assert.equal(h.sent[0]!.message, '按计划执行');
  assert.deepEqual(c.get(a), { draft: '顺便看看摘要', images: [], phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  h.setNext('lose_after_save');
  await c.send(a, '继续');
  assert.equal(c.get(a).draft, '顺便看看摘要', 'also when a lost reply is settled by a snapshot');
});

test('images go with the draft and clear with it; a message sent in its place carries none', async () => {
  const h = host();
  const c = controller(h.port);
  const image = { id: 'one', name: 'shot.png', mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' };
  c.setDraft(a, '看这张图');
  c.setImages(a, [image]);
  await c.send(a, '按计划执行');
  assert.equal(h.sent[0]!.images, undefined);
  assert.deepEqual(c.get(a).images, [image]);
  await c.send(a);
  assert.deepEqual(h.sent[1]!.images, [{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }], 'only what the model reads is sent');
  assert.deepEqual([c.get(a).draft, c.get(a).images], ['', []]);
  c.setDraft(a, 'again');
  c.setImages(a, [image]);
  h.setNext('refuse');
  await c.send(a);
  assert.deepEqual(c.get(a).images, [image], 'a refused message keeps its images');
});

test('a refused message keeps an editable draft, and the next send uses a new ID', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  h.setNext('refuse');
  await c.send(a);
  assert.deepEqual(c.get(a).phase, { kind: 'not_sent', reason: 'agent_not_configured' });
  c.setDraft(a, 'hello again');
  await c.send(a);
  assert.notEqual(h.sent[1]!.requestId, h.sent[0]!.requestId);
  assert.equal(h.saved.length, 1);
});

test('drafts are per conversation', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'for a');
  c.setDraft(b, 'for b');
  h.setReadsFail(true);
  h.setNext('lose_before_save');
  await c.send(a);
  assert.equal(c.get(a).phase.kind, 'checking');
  assert.deepEqual(c.get(b), { draft: 'for b', images: [], phase: { kind: 'idle' } });
});

test('stop cancels the outstanding turn; the draft stays editable and sends stay allowed', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: h.sent[0], quiet: undefined });
  c.setDraft(a, 'draft while working');
  await c.stop(a, h.sent[0]!.requestId);
  assert.deepEqual(c.get(a), { draft: 'draft while working', images: [], phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
  await c.send(a);
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: h.sent[1], quiet: undefined, stopping: undefined });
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
  h.settle(h.sent[0]!.requestId, 'cancelled');
  await c.checkStop(a);
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
});

test('a stop racing a finished turn reports the finished state instead of stopping it', async () => {
  const h = host();
  const c = controller(h.port);
  c.setDraft(a, 'hello');
  await c.send(a);
  h.setCancelNext('answered_race');
  await c.stop(a, h.sent[0]!.requestId);
  assert.deepEqual(c.get(a), { draft: '', images: [], phase: { kind: 'idle' }, turn: undefined, quiet: true, stopping: undefined });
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
