import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema, type ModelInput } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed } from '../../testing/core.js';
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
  const core = await openCore(root);
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    const model: ModelInput = {
      gateway: {
        name: 'Local',
        api: 'openai-completions',
        baseUrl,
        apiKey: 'synthetic',
        models: [
          { id: 'sees', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: true },
          { id: 'blind', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: false },
        ],
      },
      defaultModel: 'sees',
      compaction: { enabled: true, thresholdPercent: 85 },
    };
    await core.models.save(model);
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    assert.deepEqual(await core.tools.files({ conversationId, query: 'notes' }), {
      root: await realpath(project),
      files: ['docs/notes.md'],
    });

    const message = '看看 @docs/notes.md，和这张图';
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message,
        images: [{ mediaType: 'image/png', data: PIXEL }],
      }),
    );
    const snapshot = await settled(core, conversationId);
    const content = requests[0]!.filter(item => item.role === 'user').at(-1)!.content as {
      type: string;
      text?: string;
      image_url?: { url: string };
    }[];
    assert.equal(content[0]?.text, message, 'the typed text comes first');
    assert.deepEqual(content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${PIXEL}` } });
    assert.equal(
      content[2]?.text,
      '<file path="docs/notes.md">\nMENTIONED_FILE_CONTENT\n\n</file>',
      'the mention is attached without the comma after it',
    );
    const owner = snapshot.items.find(item => item.type === 'message' && item.role === 'owner');
    assert.deepEqual(owner?.type === 'message' && { text: owner.text, images: owner.images }, {
      text: message,
      images: 1,
    });
    assert.equal(
      owner?.type === 'message' ? owner.imagePaths?.length : 0,
      1,
      'owner image is persisted to a local file for thumbnails',
    );
    if (owner?.type === 'message' && owner.imagePaths?.[0]) {
      const saved = await readFile(owner.imagePaths[0]);
      assert.equal(saved.toString('base64'), PIXEL);
    }

    await core.models.choose({ conversationId, modelId: 'blind', provider: 'wivyn-gateway' });
    assert.equal((await core.models.composer({ conversationId })).images, false);
    await assert.rejects(
      core.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId,
          requestId: randomUUID(),
          message: 'Again',
          images: [{ mediaType: 'image/png', data: PIXEL }],
        }),
      ),
      error => errorCode(error) === 'images_not_supported',
    );
    assert.equal(
      (await core.conversations.snapshot({ conversationId })).turns.length,
      1,
      'a refused message is not saved',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the model reads the typed text first, then the images and what the Modules add; attachment-only omits empty text', () => {
  assert.equal(inputOf('Hello', [], [[], []]), 'Hello');
  assert.deepEqual(
    inputOf('Look', [{ mediaType: 'image/png', data: PIXEL }], [[{ type: 'text', text: 'added' }]]),
    [
      { type: 'text', text: 'Look' },
      { type: 'image', data: PIXEL, mimeType: 'image/png' },
      { type: 'text', text: 'added' },
    ],
  );
  assert.deepEqual(inputOf('', [{ mediaType: 'image/png', data: PIXEL }], []), [
    { type: 'image', data: PIXEL, mimeType: 'image/png' },
  ]);
  assert.deepEqual(
    inputOf('', [], [[{ type: 'text', text: '<file path="a.txt">\nhi\n</file>' }]], ['a.txt']),
    [{ type: 'text', text: '<file path="a.txt">\nhi\n</file>' }],
  );
});

test('attachment-only sends, Chinese/space file paths, directories, /skill messages and idempotent retries persist across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-attachments-'));
  const project = join(root, 'project');
  const outside = join(root, '外部 目录');
  await mkdir(join(project, '文档 资料'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(project, '文档 资料', '需求 说明.md'), 'PROJECT_CHINESE_SPACE_CONTENT');
  const externalFile = join(outside, '外部 样本.txt');
  await writeFile(externalFile, 'EXTERNAL_CHINESE_SPACE_CONTENT');
  const requests: { role: string; content: unknown }[][] = [];
  const server = await gateway((body, response) => {
    requests.push(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Received.'));
  });
  let core = await openCore(root);
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl,
        apiKey: 'synthetic',
        models: [{ id: 'sees', contextWindow: 128_000, maxTokens: 8_192, reasoning: false, images: true }],
      },
      defaultModel: 'sees',
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    // 1. Attachment-only image send: no empty text block sent to provider, transcript preserves text: "" and images: 1.
    const imageOnlyId = randomUUID();
    const imageOnly = SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId,
      requestId: imageOnlyId,
      message: ' ',
      images: [{ mediaType: 'image/png', data: PIXEL }],
    });
    await core.conversations.submit(imageOnly);
    await settled(core, conversationId);
    const firstUser = requests[0]!.filter(item => item.role === 'user').at(-1)!.content as {
      type: string;
      text?: string;
      image_url?: { url: string };
    }[];
    assert.deepEqual(firstUser, [
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PIXEL}` } },
    ]);

    // Idempotent retry succeeds; changing files or images under the same requestId conflicts.
    await core.conversations.submit(imageOnly);
    await assert.rejects(
      core.conversations.submit(SubmissionSchema.parse({ ...imageOnly, files: ['文档 资料/需求 说明.md'] })),
      error => errorCode(error) === 'request_id_conflict',
    );

    // 2. Attachment-only file + directory send with spaces and Chinese paths (project-relative + external).
    const fileOnlyId = randomUUID();
    const attachedFiles = ['文档 资料/需求 说明.md', externalFile, '文档 资料'];
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: fileOnlyId,
        message: '',
        files: attachedFiles,
      }),
    );
    await settled(core, conversationId);
    const secondUser = requests
      .at(-1)!
      .filter(item => item.role === 'user')
      .at(-1)!.content as { type: string; text?: string }[];
    assert.equal(
      secondUser.some(part => part.type === 'text' && part.text === ''),
      false,
      'no empty text part',
    );
    assert.equal(
      secondUser[0]?.text,
      '<file path="文档 资料/需求 说明.md">\nPROJECT_CHINESE_SPACE_CONTENT\n</file>',
    );
    assert.equal(
      secondUser[1]?.text,
      `<file path=${JSON.stringify(externalFile)}>\nEXTERNAL_CHINESE_SPACE_CONTENT\n</file>`,
    );
    assert.match(secondUser[2]?.text ?? '', /^<directory path="文档 资料" entries="需求 说明\.md"/);

    // 3. /skill message + explicit file + @mention + image together.
    const comboId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: comboId,
        message: '/review 检查附件',
        images: [{ mediaType: 'image/webp', data: PIXEL }],
        files: ['文档 资料/需求 说明.md'],
      }),
    );
    const snap = await settled(core, conversationId);
    const comboUser = requests
      .at(-1)!
      .filter(item => item.role === 'user')
      .at(-1)!.content as { type: string; text?: string; image_url?: { url: string } }[];
    assert.equal(comboUser[0]?.text, '/review 检查附件');
    assert.deepEqual(comboUser[1], {
      type: 'image_url',
      image_url: { url: `data:image/webp;base64,${PIXEL}` },
    });
    assert.equal(
      comboUser[2]?.text,
      '<file path="文档 资料/需求 说明.md">\nPROJECT_CHINESE_SPACE_CONTENT\n</file>',
    );

    const owners = snap.items.filter(item => item.type === 'message' && item.role === 'owner');
    assert.deepEqual(
      owners.map(item =>
        item.type === 'message' ? { text: item.text, images: item.images, files: item.files } : null,
      ),
      [
        { text: '', images: 1, files: undefined },
        { text: '', images: undefined, files: attachedFiles },
        { text: '/review 检查附件', images: 1, files: ['文档 资料/需求 说明.md'] },
      ],
    );

    // Reopen Core and verify turns + items preserve images and files identically.
    await core.close();
    core = await openCore(root);
    const reopened = await core.conversations.snapshot({ conversationId });
    assert.deepEqual(reopened.turns, snap.turns);
    assert.deepEqual(reopened.items, snap.items);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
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
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
