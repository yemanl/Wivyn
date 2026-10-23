import assert from 'node:assert/strict';
import test from 'node:test';
import { AnswerGuard, HOLD_MS, type Answer } from './answer-guard';

/** A guard with a controllable clock and timers, and a send that can lose its reply. */
function setup({ holdToApprove = false, expiresAt = null as number | null } = {}) {
  let clock = 0;
  const pending: { run: () => void; at: number }[] = [];
  const sent: Answer[] = [];
  let lose = false;
  const guard = new AnswerGuard({
    holdToApprove, expiresAt, onChange: () => {},
    send: async answer => { sent.push(answer); if (lose) { lose = false; throw new Error('runtime_unavailable'); } },
    now: () => clock,
    timers: {
      set: (run, ms) => { const timer = { run, at: clock + ms }; pending.push(timer); return timer; },
      clear: handle => { pending.splice(pending.indexOf(handle as never), 1); },
    },
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const timer of pending.filter(t => t.at <= clock)) { pending.splice(pending.indexOf(timer), 1); timer.run(); }
  };
  return { guard, sent, advance, loseNext: () => { lose = true; }, settle: () => new Promise(r => setImmediate(r)) };
}

test('only a trusted owner press answers', async () => {
  const { guard, sent } = setup();
  assert.equal(guard.press('approve', false), false);
  guard.holdStart('approve', false);
  assert.deepEqual(sent, []);
  assert.equal(guard.press('approve', true), true);
  assert.deepEqual(sent, ['approve']);
});

test('a second press while an answer is in flight or sent is ignored', async () => {
  const { guard, sent, settle } = setup();
  guard.press('approve', true);
  assert.equal(guard.press('approve', true), false);
  assert.equal(guard.press('deny', true), false);
  await settle();
  assert.equal(guard.phase.kind, 'sent');
  assert.equal(guard.press('deny', true), false);
  assert.deepEqual(sent, ['approve']);
});

test('after a lost reply only the identical answer is resent', async () => {
  const { guard, sent, loseNext, settle } = setup();
  loseNext();
  guard.press('approve', true);
  await settle();
  assert.deepEqual(guard.phase, { kind: 'lost', answer: 'approve' });
  assert.equal(guard.press('deny', true), false);
  assert.equal(guard.press('approve', true), true);
  await settle();
  assert.deepEqual(sent, ['approve', 'approve']);
  assert.equal(guard.phase.kind, 'sent');
});

test('an expired confirmation takes no answer', () => {
  const { guard, sent, advance } = setup({ expiresAt: 1_000 });
  advance(1_000);
  assert.equal(guard.press('approve', true), false);
  assert.equal(guard.press('deny', true), false);
  assert.deepEqual(sent, []);
});

test('irreversible approval needs a completed hold; a click or early release does nothing', () => {
  const { guard, sent, advance } = setup({ holdToApprove: true });
  assert.equal(guard.press('approve', true), false);
  guard.holdStart('approve', true);
  advance(HOLD_MS - 1);
  guard.holdEnd();
  advance(HOLD_MS);
  assert.deepEqual(sent, []);
  guard.holdStart('approve', true);
  advance(HOLD_MS);
  assert.deepEqual(sent, ['approve']);
});

test('denying an irreversible effect stays a plain click', () => {
  const { guard, sent } = setup({ holdToApprove: true });
  assert.equal(guard.press('deny', true), true);
  assert.deepEqual(sent, ['deny']);
});

test('a hold that outlives the expiry does not approve', () => {
  const { guard, sent, advance } = setup({ holdToApprove: true, expiresAt: HOLD_MS / 2 });
  guard.holdStart('approve', true);
  advance(HOLD_MS);
  assert.deepEqual(sent, []);
});
