import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorCode, SubmissionSchema } from '@wivyn/protocol';
import { openCore } from '../apps/core/src/fixtures/core.js';

const directory = await mkdtemp(join(tmpdir(), 'wivyn-smoke-'));
let core = await openCore(directory);
try {
  assert.equal(await core.models.readiness({}), 'not_configured');
  const root = await core.root();
  assert.deepEqual((await core.conversations.snapshot({ conversationId: root })).turns, []);
  await assert.rejects(core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: root, requestId: randomUUID(), message: 'Synthetic runtime smoke.' })), error => errorCode(error) === 'agent_not_configured');
  await assert.rejects(openCore(directory), /locked/);
  const created = await core.conversations.create({ conversationId: randomUUID() });
  await core.close();
  core = await openCore(directory);
  assert.equal(await core.root(), root);
  assert.ok((await core.conversations.list({})).conversations.some(item => item.conversationId === created.conversationId));
  assert.deepEqual((await core.conversations.snapshot({ conversationId: created.conversationId })).turns, []);
} finally {
  await core.close();
  await rm(directory, { recursive: true, force: true });
}
process.stdout.write('Private core smoke passed. Keyless startup, admission rejection, exclusive ownership and conversation restart persistence verified.\n');
