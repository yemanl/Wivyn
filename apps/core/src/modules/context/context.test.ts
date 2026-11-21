import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
import { promptConstants } from './prompts.js';

test('identity injects the initial SOUL base constant into system prompts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-identity-'));
  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    prompts.push(JSON.stringify(body.messages.filter(message => message.role === 'system')));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello.' }));
    await settled(core, conversationId);
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0]!.includes('我是 Wivyn'));
    assert.ok(promptConstants.base.includes('我是 Wivyn'));
  } finally {
    await core.close(); await server.close(); await rm(root, { recursive: true, force: true });
  }
});
