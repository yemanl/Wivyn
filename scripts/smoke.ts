import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorCode, SubmissionSchema } from '@wivyn/accord';
import { openHeartwood } from '../apps/heartwood/src/fixtures/heartwood.js';

const directory = await mkdtemp(join(tmpdir(), 'wivyn-smoke-'));
let heartwood = await openHeartwood(directory);
try {
  assert.equal(await heartwood.models.readiness({}), 'not_configured');
  const root = await heartwood.root();
  assert.deepEqual((await heartwood.conversations.snapshot({ conversationId: root })).turns, []);
  await assert.rejects(heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: root, requestId: randomUUID(), message: 'Synthetic runtime smoke.' })), error => errorCode(error) === 'agent_not_configured');
  await assert.rejects(openHeartwood(directory), /locked/);
  const created = await heartwood.conversations.create({ conversationId: randomUUID() });
  await heartwood.close();
  heartwood = await openHeartwood(directory);
  assert.equal(await heartwood.root(), root);
  assert.ok((await heartwood.conversations.list({})).conversations.some(item => item.conversationId === created.conversationId));
  assert.deepEqual((await heartwood.conversations.snapshot({ conversationId: created.conversationId })).turns, []);
} finally {
  await heartwood.close();
  await rm(directory, { recursive: true, force: true });
}
process.stdout.write('Private Heartwood runtime smoke passed. Keyless startup, admission rejection, exclusive ownership and conversation restart persistence verified.\n');
