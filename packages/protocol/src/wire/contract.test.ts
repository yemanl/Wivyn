import { test } from 'node:test';
import { z } from 'zod';
import { createClient, defineContract, errorCode, implement, ModuleError, readEvent, type Transport } from '../index.js';
import assert from 'node:assert/strict';

const echo = defineContract({
  name: 'echo',
  methods: { say: { input: z.strictObject({ text: z.string().max(5) }), output: z.strictObject({ text: z.string() }) } },
  events: { said: z.strictObject({ text: z.string() }) },
});

test('a client validates input before calling and the reply before trusting it', async () => {
  const calls: unknown[][] = [];
  let reply: unknown = { text: 'hi' };
  const transport: Transport = { call: async (...args) => { calls.push(args); return reply; }, on: () => () => {} };
  const client = createClient(echo, () => transport);
  assert.deepEqual(await client.say({ text: 'hi' }), { text: 'hi' });
  assert.deepEqual(calls, [['echo', 'say', { text: 'hi' }]]);
  await assert.rejects(client.say({ text: 'too long' }), /invalid_input/);
  assert.equal(calls.length, 1, 'invalid input never crosses the channel');
  reply = { text: 'hi', secret: true };
  await assert.rejects(client.say({ text: 'hi' }), /invalid_output/);
});

test('events are narrowed by Module, name and schema', () => {
  assert.deepEqual(readEvent(echo, 'said', { module: 'echo', event: 'said', payload: { text: 'a' } }), { text: 'a' });
  assert.equal(readEvent(echo, 'said', { module: 'other', event: 'said', payload: { text: 'a' } }), undefined);
  assert.equal(readEvent(echo, 'said', { module: 'echo', event: 'said', payload: { text: 1 } }), undefined);
});

test('an implementation validates both sides and keeps unexpected failures private', async () => {
  let output: unknown = { text: 'ok' };
  let failure: unknown;
  const served = implement(echo, { say: async () => { if (failure) throw failure; return output as { text: string }; } });
  assert.deepEqual(await served.call('say', { text: 'hi' }), { text: 'ok' });
  const code = (promise: Promise<unknown>) => promise.then(() => 'ok', errorCode);
  assert.equal(await code(served.call('say', { text: 'too long' })), 'invalid_input');
  assert.equal(await code(served.call('shout', {})), 'unknown_method');
  assert.equal(await code(served.call('toString', {})), 'unknown_method');
  output = { text: 1 };
  assert.equal(await code(served.call('say', { text: 'hi' })), 'invalid_output');
  failure = new ModuleError('busy');
  assert.equal(await code(served.call('say', { text: 'hi' })), 'busy');
  failure = new Error('/private/path');
  assert.equal(await code(served.call('say', { text: 'hi' })), 'module_failed');
  failure = Object.assign(new ModuleError('Not A Code'), {});
  assert.equal(await code(served.call('say', { text: 'hi' })), 'module_failed');
});
