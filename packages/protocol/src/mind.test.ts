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

test('mind methods enforce bounded strict inputs', () => {
  assert.ok(memory.methods.records.input.safeParse({ type: 'world' }).success);
  assert.ok(memory.methods.recall.input.safeParse({ query: 'Alice', type: 'world' }).success);
  assert.ok(memory.methods.writeFact.input.safeParse({ type: 'behavior', fact: 'Be concise.' }).success);
  assert.ok(memory.methods.forgetFact.input.safeParse({ type: 'behavior', fact: 'Be concise.' }).success);
  assert.ok(
    memory.methods.forgetFact.input.safeParse({
      type: 'workstream',
      fact: 'The release passed validation.',
      meta: { path: 'workstream/release', date: '2026-12-01' },
    }).success,
  );
  assert.equal(
    memory.methods.forgetFact.input.safeParse({
      type: 'workstream',
      fact: 'The release passed validation.',
      meta: { date: '' },
    }).success,
    false,
  );
  for (const input of [{ type: 'behavior', fact: '' }, { type: 'unknown', fact: 'x' }, { type: 'behavior', fact: 'x', extra: true }]) {
    assert.equal(memory.methods.writeFact.input.safeParse(input).success, false);
  }
  assert.equal(emotion.methods.thread.input.safeParse({ days: 367 }).success, false);
});

test('changeset kinds round-trip and an unknown kind is refused at the output boundary', () => {
  const page = { changesets: [{ id: 'c-1', kind: 'memory_write', summary: 'Wrote fact', origin: 'tool', createdAt: '2026-11-18T00:00:00.000Z', reverted: false }], next: null };
  assert.deepEqual(pulse.methods.changesets.output.parse(JSON.parse(JSON.stringify(page))), page);
  assert.equal(pulse.methods.changesets.output.safeParse({ ...page, changesets: [{ ...page.changesets[0], kind: 'memory_remember' }] }).success, false);
  assert.equal(pulse.methods.changesets.output.safeParse({ ...page, changesets: [{ ...page.changesets[0], kind: 'renamed_in_core' }] }).success, false);
  assert.equal(pulse.methods.changesets.output.safeParse({ ...page, changesets: [{ ...page.changesets[0], kind: undefined }] }).success, false);
});
