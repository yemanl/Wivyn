import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema, type ActivityEvent, type ModelInput } from '@wivyn/protocol';
import { gateway, openCore, streamed, until } from '../../testing/core.js';

// Keys without a recognisable shape: only the core's own knowledge of them can redact them.
const MODEL_KEY = 'qx7MODELsavedKEYplain';
const WEB_KEY = 'tw9WEBsavedKEYplain';

test('activity redacts provider and web keys saved through settings, also when they change while a stream is open', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-activity-'));
  let reply = `model ${MODEL_KEY} web ${WEB_KEY}`;
  const server = await gateway((_body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(reply));
  });
  const core = await openCore(root);
  const model = (apiKey: string): ModelInput => ({
    providers: [{ id: 'local', name: 'Local', baseUrl: `http://127.0.0.1:${server.port}/v1`, enabled: true, apiKey, models: [
      { id: 'plain', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
    ] }],
    defaultModel: { provider: 'local', modelId: 'plain' },
    compaction: { enabled: true, thresholdPercent: 85 },
  });
  const events: ActivityEvent[] = [];
  const answer = async (streamId: string, requestId: string) => {
    let text: string | undefined;
    await until(async () => {
      events.push(...await core.activity.poll({ streamId }));
      for (const event of events) {
        if (event.kind === 'resync_required') continue;
        const request = event.projection.requests.find(item => item.requestId === requestId);
        if (request?.status === 'committed') text = request.answer.text;
      }
      return text !== undefined;
    }, 'the answer never reached activity');
    return text!;
  };
  try {
    await core.models.save(model(MODEL_KEY));
    await core.web.save({ provider: 'tavily', apiKey: WEB_KEY });
    const conversationId = await core.root();
    const { streamId } = await core.activity.attach({ conversationId });

    const first = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: first, message: 'echo' }));
    const text = await answer(streamId, first);
    assert.ok(!text.includes(MODEL_KEY) && !text.includes(WEB_KEY), text);
    assert.equal(text, 'model [redacted] web [redacted]');

    // A key saved after the stream opened is redacted without re-attaching.
    const rotated = 'rq3ROTATEDkeyPLAIN';
    await core.models.save(model(rotated));
    reply = `rotated ${rotated}`;
    const second = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: second, message: 'again' }));
    assert.equal(await answer(streamId, second), 'rotated [redacted]');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
