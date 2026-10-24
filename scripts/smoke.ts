import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SubmissionSchema, SnapshotSchema } from '@wivyn/accord';
import { AdmissionError, openAgent } from '../apps/heartwood/src/agent.js';
import { providerFromEnvironment } from '../apps/heartwood/src/provider.js';

const directory = await mkdtemp(join(tmpdir(), 'wivyn-smoke-'));
const options = { dataDirectory: join(directory, 'data'), home: join(directory, 'home'), provider: providerFromEnvironment({}) };
let agent = await openAgent(options);
try {
  assert.equal(agent.readiness(), 'not_configured');
  const initial = SnapshotSchema.parse(await agent.snapshot());
  assert.deepEqual(initial.turns, []);
  await assert.rejects(agent.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: initial.conversationId, requestId: randomUUID(), message: 'Synthetic runtime smoke.' })), error => error instanceof AdmissionError && error.code === 'agent_not_configured');
  await assert.rejects(openAgent(options), /locked/);
  const created = await agent.createConversation(randomUUID());
  await agent.close();
  agent = await openAgent(options);
  assert.equal((await agent.snapshot()).conversationId, initial.conversationId);
  assert.ok((await agent.listConversations()).conversations.some(item => item.conversationId === created.conversationId));
  assert.deepEqual(SnapshotSchema.parse(await agent.snapshot(created.conversationId)).turns, []);
} finally {
  await agent.close();
  await rm(directory, { recursive: true, force: true });
}
process.stdout.write('Private Heartwood runtime smoke passed. Keyless startup, admission rejection, exclusive ownership and conversation restart persistence verified.\n');
