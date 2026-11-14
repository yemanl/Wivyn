import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
import { personaHits } from '../../testing/persona.js';

test('identity is a neutral constant: fresh homes seed no soul file and existing soul files never enter context', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-identity-'));
  const prompts: string[] = [];
  const server = await gateway((body, response) => {
    prompts.push(JSON.stringify(body.messages.filter(message => message.role === 'system')));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const home = join(root, 'home');
  const file = join(home, 'SOUL.md');
  let core = await openCore(root, { env: server.env() });
  try {
    await assert.rejects(access(file), { code: 'ENOENT' });
    await core.close();
    await mkdir(home, { recursive: true });
    await writeFile(file, 'LEGACY_PERSONALITY_SHOULD_NEVER_REACH_THE_MODEL');
    core = await openCore(root, { env: server.env() });
    const conversationId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello.' }));
    await settled(core, conversationId);
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0]!, /LEGACY_PERSONALITY|SOUL\.md/);
    assert.deepEqual(personaHits({ system: prompts[0]! }), []);
  } finally {
    await core.close(); await server.close(); await rm(root, { recursive: true, force: true });
  }
});
