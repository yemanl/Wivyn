import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planningTools, workingTools } from './tools.js';

const hidden = ['write', 'edit', 'bash'];

test('planning hides the tools that change things and offers plan_ready; working undoes exactly that', () => {
  const unset = planningTools(undefined, hidden);
  assert.deepEqual(unset, { modelTools: { remove: hidden, add: ['plan_ready'] }, removed: hidden });
  assert.equal(workingTools(unset.modelTools, unset.removed), undefined, 'an unset filter comes back unset');

  // Another writer's names stay: an earlier remove, and tools tool_search loaded before and during planning.
  const object = planningTools({ remove: ['bash'], add: ['mcp_x'] }, hidden);
  assert.deepEqual(object, {
    modelTools: { remove: ['bash', 'write', 'edit'], add: ['mcp_x', 'plan_ready'] },
    removed: ['write', 'edit'],
  });
  const loaded = { ...object.modelTools, add: [...object.modelTools.add, 'mcp_y'] };
  assert.deepEqual(workingTools(loaded, object.removed), { remove: ['bash'], add: ['mcp_x', 'mcp_y'] });

  const array = planningTools(['read', 'write', 'grep'], hidden);
  assert.deepEqual(array, { modelTools: ['read', 'grep', 'plan_ready'], removed: ['write'] });
  assert.deepEqual(workingTools(array.modelTools, array.removed), ['read', 'grep', 'write']);
});
