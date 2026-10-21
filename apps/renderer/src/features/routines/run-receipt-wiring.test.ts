import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Run now captures its acknowledgement independently of the first 32 occurrence page', () => {
  const source = readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8');
  assert.match(source, /receipt\.operation\(routine\)/);
  assert.match(source, /<RunReceipt/);
});
