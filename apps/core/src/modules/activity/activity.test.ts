import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema, type ActivityEvent, type ModelInput } from '@wivyn/protocol';
import type { Conversation, ConversationView, SubmissionId, SubmissionRecord } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import { gateway, openCore, streamed, until } from '../../testing/core.js';
import { projectActivity } from './projection.js';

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
    gateway: { name: 'Local', api: 'openai-completions', baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey, models: [
      { id: 'plain', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
    ] },
    defaultModel: 'plain',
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

test('projectActivity resolves activeRequestId even when 17+ admissions push the active request outside the 16-request window', async () => {
  const conversationId = randomUUID();
  const nativeId = 42 as Conversation['id'];
  const allRequestIds = Array.from({ length: 18 }, () => randomUUID());
  const activeRequestId = allRequestIds[0]!;
  const activeSubmissionId = 100 as SubmissionId;

  const byRequest = new Map<string, SubmissionRecord>();
  const byId = new Map<SubmissionId, SubmissionRecord>();
  for (let i = 0; i < allRequestIds.length; i++) {
    const reqId = allRequestIds[i]!;
    const subId = (100 + i) as SubmissionId;
    const record: SubmissionRecord =
      i === 0
        ? {
            id: subId,
            conversationId: nativeId,
            requestId: reqId,
            type: 'input',
            status: 'placed',
            entry: 1 as never,
          }
        : {
            id: subId,
            conversationId: nativeId,
            requestId: reqId,
            type: 'input',
            status: 'queued',
          };
    byRequest.set(reqId, record);
    byId.set(subId, record);
  }

  const view = {
    conversation: { id: nativeId },
    entries: [],
    docs: {
      'pi.live': {
        run: { taskId: 1, inputs: [activeSubmissionId] },
        generation: {
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Long-running active response' }],
          },
        },
      },
    },
  } as unknown as ConversationView;

  // Test both O(1) tx.submission lookup AND fallback scan when tx.submission is absent.
  for (const includeDirectLookup of [true, false]) {
    const fakeConversation = {
      id: nativeId,
      async commit<T>(fn: (tx: unknown) => Promise<T>) {
        return fn({
          submissionByRequest: async (_cid: unknown, reqId: string) => byRequest.get(reqId),
          ...(includeDirectLookup ? { submission: async (id: SubmissionId) => byId.get(id) } : {}),
          entry: async () => undefined,
        });
      },
    } as unknown as Conversation;

    const projection = await projectActivity(
      {
        conversation: fakeConversation,
        conversationId,
        recentRequestIds: async () => allRequestIds,
        secrets: [],
      },
      view,
      BACKGROUND_CONTEXT,
    );
    assert.equal(projection.windowed, true);
    assert.equal(projection.requests.length, 16);
    assert.equal(
      projection.requests.some(r => r.requestId === activeRequestId),
      false,
      'active request must lie outside the bounded 16-request window',
    );
    assert.equal(
      projection.activeRequestId,
      activeRequestId,
      `activeRequestId must resolve outside the 16-request window (direct=${includeDirectLookup})`,
    );
    assert.equal(projection.provisional?.text, 'Long-running active response');
  }
});
