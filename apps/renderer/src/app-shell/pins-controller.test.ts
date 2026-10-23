import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversationPins, ConversationPinsPort } from '@wivyn/contracts';
import { PinsController } from './pins-controller';

const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const c = '00000000-0000-4000-8000-00000000000c';

/** A port whose next write loses its reply, as when the Engine restarts mid-request. */
function engine(start: ConversationPins) {
  let pins = start;
  const sent: unknown[] = [];
  let loseReply = false;
  const port: ConversationPinsPort = {
    read: async () => pins,
    set: async input => { sent.push(input); if (loseReply) { loseReply = false; throw new Error('runtime_unavailable'); } return pins; },
    reorder: async input => { sent.push(input); if (loseReply) { loseReply = false; throw new Error('runtime_unavailable'); } return pins; },
  };
  return { port, sent, loseNextReply: () => { loseReply = true; }, replace: (next: ConversationPins) => { pins = next; } };
}

test('a lost pin reply is retried only after a read shows it did not happen, with the same request', async () => {
  const e = engine({ revision: 1, conversationIds: [a] });
  const pins = new PinsController(e.port, () => {});
  await pins.read();

  e.loseNextReply();
  await pins.set({ conversationId: b, pinned: true });
  assert.equal(pins.state.retryable, true);
  await pins.set({ conversationId: c, pinned: true }); // blocked while the first outcome is unknown
  assert.equal(e.sent.length, 1);

  e.replace({ revision: 2, conversationIds: [a, b] }); // the retry lands this time
  e.port.set = async input => { e.sent.push(input); return { revision: 2, conversationIds: [a, b] }; };
  await pins.retry();
  assert.deepEqual(e.sent, [{ conversationId: b, pinned: true }, { conversationId: b, pinned: true }]);
  assert.equal(pins.state.unknown, null);
});

test('a lost reorder is not offered again once the pins changed elsewhere', async () => {
  const e = engine({ revision: 3, conversationIds: [a, b] });
  const pins = new PinsController(e.port, () => {});
  await pins.read();

  e.loseNextReply();
  e.port.read = async () => ({ revision: 4, conversationIds: [a, b, c] });
  await pins.reorder([b, a]);
  assert.equal(pins.state.unknown, null);
  assert.equal(pins.state.retryable, false);
  await pins.retry();
  assert.equal(e.sent.length, 1);
});

test('an older revision never replaces a newer one', async () => {
  const e = engine({ revision: 5, conversationIds: [a] });
  const pins = new PinsController(e.port, () => {});
  await pins.read();
  e.replace({ revision: 4, conversationIds: [] });
  await pins.read();
  assert.deepEqual(pins.state.confirmed, { revision: 5, conversationIds: [a] });
});

test('pins read during Engine start-up become available once a later read succeeds', async () => {
  const e = engine({ revision: 1, conversationIds: [a] });
  const read = e.port.read;
  e.port.read = async () => { throw new Error('runtime_unavailable'); };
  const pins = new PinsController(e.port, () => {});
  await pins.read();
  assert.equal(pins.state.available, false);

  e.port.read = read;
  await pins.read();
  assert.equal(pins.state.available, true);
  assert.equal(pins.state.notice, '');
});
