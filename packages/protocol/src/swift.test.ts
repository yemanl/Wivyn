import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { SWIFT_OUTPUT, swiftSource } from './swift.js';

test('the app\'s Swift types match the protocol (run pnpm swift after changing a schema)', async () => {
  const committed = await readFile(join(import.meta.dirname, '../../..', SWIFT_OUTPUT), 'utf8');
  assert.ok(committed === swiftSource(), `${SWIFT_OUTPUT} is stale: run pnpm swift`);
  // Automations.Update.Input exposes explicit clear flags so Swift callers can distinguish omitted vs cleared bounds.
  const updateBlockStart = committed.indexOf('public enum Update: Method {\n      public static let module = "automations"');
  assert.ok(updateBlockStart >= 0, 'Automations.Update block missing from generated Swift');
  const updateBlockEnd = committed.indexOf('public enum Delete: Method {', updateBlockStart);
  assert.ok(updateBlockEnd > updateBlockStart, 'Automations.Delete block missing from generated Swift');
  const updateBlock = committed.slice(updateBlockStart, updateBlockEnd);
  assert.ok(updateBlock.includes('public var clearExpiresAt: Bool?'));
  assert.ok(updateBlock.includes('public var clearMaxRuns: Bool?'));
  assert.ok(updateBlock.includes('public var clearUntil: Bool?'));
  assert.ok(updateBlock.includes('try container.encodeIfPresent(clearExpiresAt, forKey: .clearExpiresAt)'));
  assert.ok(updateBlock.includes('try container.encodeIfPresent(clearMaxRuns, forKey: .clearMaxRuns)'));
  assert.ok(updateBlock.includes('try container.encodeIfPresent(clearUntil, forKey: .clearUntil)'));
});
