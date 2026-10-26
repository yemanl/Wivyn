import assert from 'node:assert/strict';
import test from 'node:test';
import { neighbourOf, useTabs } from './tabs-store';

const ids = () => useTabs.getState().ids;

test('a conversation takes over the active tab, opens beside it on request, and an open one is only focused', () => {
  const { show } = useTabs.getState();
  useTabs.setState({ ids: [] });
  show('a', null, false);
  show('b', 'a', false);
  assert.deepEqual(ids(), ['b']);
  show('c', 'b', true);
  show('d', 'b', true);
  assert.deepEqual(ids(), ['b', 'd', 'c']);
  show('c', 'd', false);
  assert.deepEqual(ids(), ['b', 'd', 'c']);
});

test('tabs of archived or missing conversations close, the selected one always has a tab, and closing lands on a neighbour', () => {
  useTabs.setState({ ids: ['a', 'b', 'c'] });
  useTabs.getState().reconcile(new Set(['a', 'c', 'e']), 'e');
  assert.deepEqual(ids(), ['a', 'c', 'e']);
  assert.equal(neighbourOf(ids(), 'c'), 'e');
  assert.equal(neighbourOf(ids(), 'e'), 'c');
  useTabs.getState().close('c');
  assert.deepEqual(ids(), ['a', 'e']);
});
