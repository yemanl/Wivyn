import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMindPrompts, personaHits } from './persona.js';

test('mind prompt constants and defaults have no prescribed persona', checkMindPrompts);

test('the persona check rejects English traits, Chinese roles and service flattery', () => {
  for (const text of ['Be warm.', 'Be her 女友.', 'Happy to help.']) {
    assert.notEqual(personaHits({ fixture: text }).length, 0);
  }
  assert.deepEqual(
    personaHits({ fixture: 'Memories develop through experience. A warmer is a device.' }),
    [],
  );
});
