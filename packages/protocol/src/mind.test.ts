import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { emotion, memory, pulse, self } from './index.js';

const contracts = [memory, emotion, self, pulse];

test('mind contracts round-trip views and refuse raw mood values at every output boundary', () => {
  const thread = { days: [{ date: '2026-11-14', tone: 'even', felt: ['An unfinished thought.'] }] };
  assert.deepEqual(emotion.methods.thread.output.parse(JSON.parse(JSON.stringify(thread))), thread);
  assert.equal(emotion.methods.thread.output.safeParse({ days: [{ ...thread.days[0], valence: 0.2 }] }).success, false);
  assert.equal(self.methods.portrait.output.safeParse({ narrative: '', dispositions: [], relationship: { summary: '', trust: 0.3 } }).success, false);
  assert.equal(pulse.methods.status.output.safeParse({ state: 'awake', lastSleepAt: null, events: [], mood: { valence: 0 } }).success, false);
  for (const contract of contracts) for (const [name, method] of Object.entries(contract.methods)) {
    const schema = z.toJSONSchema(method.output);
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      if ('type' in value) assert.notEqual(value.type, 'number', contract.name + '.' + name + ' must not expose continuous values');
      Object.values(value).forEach(visit);
    };
    visit(schema);
  }
});

test('mind methods enforce bounded strict inputs while existing file methods remain available', () => {
  assert.ok(memory.methods.nodes.input.safeParse({ kind: 'episode' }).success);
  assert.ok(memory.methods.revise.input.safeParse({ id: 'node-1', whenToRecall: 'When revisiting the design.' }).success);
  for (const input of [{ id: 'node-1' }, { id: 'node-1', content: '' }, { id: 'node-1', valence: 0.2 }]) {
    assert.equal(memory.methods.revise.input.safeParse(input).success, false);
  }
  assert.equal(emotion.methods.thread.input.safeParse({ days: 367 }).success, false);
  assert.equal(pulse.methods.settings.input.safeParse({ budget: { perRunTokens: 0, dailyTokens: 30_000 } }).success, false);
  assert.ok(memory.methods.files.input.safeParse({}).success);
  assert.ok(memory.methods.read.input.safeParse({ path: '/tmp/USER.md' }).success);
});
