import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { SWIFT_OUTPUT, swiftSource } from './swift.js';

test('the app\'s Swift types match the protocol (run pnpm swift after changing a schema)', async () => {
  const committed = await readFile(join(import.meta.dirname, '../../..', SWIFT_OUTPUT), 'utf8');
  assert.ok(committed === swiftSource(), `${SWIFT_OUTPUT} is stale: run pnpm swift`);
});
