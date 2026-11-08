import assert from 'node:assert/strict';
import test from 'node:test';
import { todo, type VineEvent, type WivynBridge } from '@wivyn/accord';
import { listen } from './bridge';

const conversationId = '00000000-0000-4000-8000-000000000001';

test('listen passes on only its Vine and event with a payload that matches, until unsubscribed', () => {
  const listeners = new Set<(event: VineEvent) => void>();
  const channel: WivynBridge = { call: async () => null, on: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
  Object.assign(globalThis, { window: { wivyn: channel } });
  const send = (event: VineEvent) => { for (const listener of listeners) listener(event); };
  const heard: string[] = [];

  const off = listen(todo, 'changed', changed => heard.push(changed.conversationId));
  send({ vine: 'todo', event: 'changed', payload: { conversationId } });
  send({ vine: 'plan', event: 'changed', payload: { conversationId } });
  send({ vine: 'todo', event: 'written', payload: { conversationId } });
  send({ vine: 'todo', event: 'changed', payload: { conversationId: 'not-an-id' } });
  off();
  send({ vine: 'todo', event: 'changed', payload: { conversationId } });

  assert.deepEqual(heard, [conversationId]);
  assert.equal(listeners.size, 0);
});
