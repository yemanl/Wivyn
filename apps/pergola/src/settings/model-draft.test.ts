import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftIdentity, sameModelEndpoint } from './model-draft.js';

test('draft edits discard late success and failure, duplicate clicks and unmounted results', async () => {
  const identity = createDraftIdentity();
  let resolve!: () => void;
  const response = new Promise<void>(done => { resolve = done; });
  const first = identity.begin()!;
  assert.equal(identity.begin(), undefined);
  let shown = '';
  const late = response.then(() => { if (identity.current(first)) shown = 'old models'; });
  identity.invalidate();
  const second = identity.begin()!;
  resolve(); await late;
  identity.finish(first);
  assert.equal(shown, '');
  assert.equal(identity.begin(), undefined);
  assert.equal(identity.current(second), true);
  identity.dispose();
  assert.equal(identity.current(second), false);
  assert.equal(identity.begin(), undefined);
});

test('credential affordance requires the same normalized service endpoint', () => {
  assert.equal(sameModelEndpoint('https://example.com:443/v1/', 'https://example.com/v1'), true);
  assert.equal(sameModelEndpoint('https://example.com/v1', 'https://example.com/v2'), false);
  assert.equal(sameModelEndpoint('bad', 'bad'), false);
});
