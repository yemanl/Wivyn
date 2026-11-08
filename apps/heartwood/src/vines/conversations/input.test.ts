import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type ModelInput } from '@wivyn/accord';
import { gateway, openHeartwood, settled, streamed } from '../../fixtures/heartwood.js';
import { inputOf, waitingImages } from './input.js';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('an image and a mentioned file reach the provider request, and the transcript keeps the message as typed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-input-'));
  const project = join(root, 'project');
  await mkdir(join(project, 'docs'), { recursive: true });
  await writeFile(join(project, 'docs', 'notes.md'), 'MENTIONED_FILE_CONTENT\n');
  const requests: { role: string; content: unknown }[][] = [];
  const server = await gateway((body, response) => {
    requests.push(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Seen.'));
  });
  const heartwood = await openHeartwood(root);
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    const model: ModelInput = {
      providers: [{ id: 'local', name: 'Local', baseUrl, enabled: true, apiKey: 'synthetic', models: [
        { id: 'sees', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: true },
        { id: 'blind', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
      ] }],
      defaultModel: { provider: 'local', modelId: 'sees' },
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await heartwood.models.save(model);
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    assert.deepEqual(await heartwood.tendril.files({ conversationId, query: 'notes' }), { root: await realpath(project), files: ['docs/notes.md'] });

    const message = '看看 @docs/notes.md，和这张图';
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message, images: [{ mediaType: 'image/png', data: PIXEL }] }));
    const snapshot = await settled(heartwood, conversationId);
    const content = requests[0]!.filter(item => item.role === 'user').at(-1)!.content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.equal(content[0]?.text, message, 'the typed text comes first');
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${PIXEL}` } });
    assert.equal(content[2]?.text, '<file path="docs/notes.md">\nMENTIONED_FILE_CONTENT\n\n</file>', 'the mention is attached without the comma after it');
    const owner = snapshot.items.find(item => item.type === 'message' && item.role === 'owner');
    assert.deepEqual(owner?.type === 'message' && { text: owner.text, images: owner.images }, { text: message, images: 1 });

    await heartwood.models.choose({ conversationId, modelId: 'blind', provider: 'local' });
    assert.equal((await heartwood.models.composer({ conversationId })).images, false);
    await assert.rejects(heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Again', images: [{ mediaType: 'image/png', data: PIXEL }] })),
      error => errorCode(error) === 'images_not_supported');
    assert.equal((await heartwood.conversations.snapshot({ conversationId })).turns.length, 1, 'a refused message is not saved');
  } finally { await heartwood.close(); await server.close(); await rm(root, { recursive: true, force: true }); }
});

test('the model reads the typed text first, then the images and what the Vines add; text alone stays text', () => {
  assert.equal(inputOf('Hello', [], [[], []]), 'Hello');
  assert.deepEqual(inputOf('Look', [{ mediaType: 'image/png', data: PIXEL }], [[{ type: 'text', text: 'added' }]]), [
    { type: 'text', text: 'Look' }, { type: 'image', data: PIXEL, mimeType: 'image/png' }, { type: 'text', text: 'added' },
  ]);
});

test('images wait in a file of their own until their message is in', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wivyn-waiting-'));
  try {
    const waiting = waitingImages(() => directory);
    const requestId = randomUUID();
    assert.deepEqual(await waiting.ids(), []);
    await waiting.keep(requestId, [{ mediaType: 'image/png', data: PIXEL }]);
    assert.deepEqual(await waiting.ids(), [requestId]);
    assert.deepEqual(await waiting.read(requestId), [{ mediaType: 'image/png', data: PIXEL }]);
    await waiting.drop(requestId);
    assert.deepEqual(await waiting.read(requestId), [], 'gone images read as none');
    assert.deepEqual(await waiting.ids(), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
