import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ASK_TOOL, SubmissionSchema } from '@wivyn/accord';
import { gateway, openHeartwood, settled, streamed } from '../fixtures/heartwood.js';

test('switching a built-in Vine off takes its tool out of the next turn, and switching it on brings it back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-switch-'));
  const offered: boolean[] = [];
  const model = await gateway((body, response) => {
    offered.push(body.tools?.some(tool => tool.function.name === ASK_TOOL) ?? false);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  const heartwood = await openHeartwood(root, { env: model.env() });
  const send = async () => {
    const conversationId = await heartwood.root();
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Go on.' }));
    await settled(heartwood, conversationId);
  };
  try {
    await send();
    await heartwood.trellis.switch({ name: 'ask', on: false });
    assert.equal((await heartwood.trellis.vines({})).find(vine => vine.name === 'ask')?.status, 'off');
    assert.ok(heartwood.events.some(event => event.vine === 'trellis' && event.event === 'changed'));
    await send();
    await heartwood.trellis.switch({ name: 'ask', on: true });
    await send();
    assert.deepEqual(offered, [true, false, true]);
    await assert.rejects(heartwood.trellis.switch({ name: 'conversations', on: false }), /essential_vine/);
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});
