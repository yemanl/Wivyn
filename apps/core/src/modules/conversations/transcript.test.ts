import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import type { EntryId, EntryRecord, LiveState } from '@earendil-works/pi-durable';
import { gatewayEnv, openCore } from '../../testing/core.js';
import { TASK_REPORT_ENTRY_KIND } from './registry.js';
import { messagesOf, projectTranscript } from './transcript.js';

const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const call = (index: number, id: string, name: string, args: object) => ({
  index,
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

test('tool calls, their output and diffs read back unchanged after a restart, page by page', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-transcript-'));
  const home = join(root, 'home');
  const file = join(root, 'notes.txt');
  let requests = 0;
  const server = createServer(async (request, response) => {
    for await (const _ of request) {
      /* drain */
    }
    requests++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // First request: one bash call and one edit in the same round. Second: the answer.
    if (requests === 1)
      response.end(
        chunk({
          role: 'assistant',
          tool_calls: [
            call(0, 'call_bash', 'bash', { command: 'printf hello' }),
            call(1, 'call_edit', 'apply_patch', {
              patch: `*** Begin Patch\n*** Update File: ${file}\n@@\n-old line\n+new line\n*** End Patch`,
            }),
          ],
        }) +
          chunk({}, 'tool_calls') +
          'data: [DONE]\n\n',
      );
    else
      response.end(chunk({ role: 'assistant', content: 'Done.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = gatewayEnv(address.port);
  await mkdir(home);
  await writeFile(file, 'old line\n');
  const open = () => openCore(root, { env });
  let core = await open();
  try {
    const conversationId = await core.root();
    const requestId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId,
        message: 'Run it and fix the note.',
      }),
    );
    let snapshot = await core.conversations.snapshot({ conversationId });
    for (let i = 0; i < 200 && snapshot.turns[0]?.status !== 'answered'; i++) {
      await pause(25);
      snapshot = await core.conversations.snapshot({ conversationId });
    }
    assert.equal(snapshot.turns[0]?.status, 'answered');
    assert.ok(snapshot.turns[0]?.createdAt && !Number.isNaN(Date.parse(snapshot.turns[0].createdAt)));

    const { items } = snapshot;
    assert.deepEqual(
      items.map(item => [item.seq, item.type, item.requestId, item.live]),
      [
        [0, 'message', requestId, false],
        [1, 'tool', requestId, false],
        [2, 'tool', requestId, false],
        [3, 'message', requestId, false],
      ],
    );
    const [bash, edit] = items.filter(item => item.type === 'tool');
    assert.ok(bash?.type === 'tool' && edit?.type === 'tool');
    assert.deepEqual(
      [bash.name, bash.status, bash.contentType, bash.arguments],
      ['bash', 'done', 'terminal', { command: 'printf hello' }],
    );
    assert.match(bash.output, /hello/);
    assert.deepEqual([edit.name, edit.status, edit.contentType], ['apply_patch', 'done', 'diff']);
    assert.ok(edit.details && typeof edit.details === 'object' && !Array.isArray(edit.details));
    assert.match(String(edit.details.diff), /new line/);
    assert.deepEqual(items[3], {
      seq: 3,
      type: 'message',
      role: 'wivyn',
      requestId,
      live: false,
      text: 'Done.',
      answer: 'final',
    });

    await core.close();
    core = await open();
    const reopened = await core.conversations.snapshot({ conversationId });
    assert.deepEqual(
      [reopened.turns, reopened.items, reopened.page],
      [snapshot.turns, items, { before: null }],
    );

    // The newest two items, then the page before them.
    const newest = await core.conversations.snapshot({ conversationId, page: { limit: 2 } });
    assert.deepEqual([newest.items, newest.page], [items.slice(2), { before: 2 }]);
    const older = await core.conversations.snapshot({ conversationId, page: { before: 2, limit: 2 } });
    assert.deepEqual([older.items, older.page], [items.slice(0, 2), { before: null }]);
  } finally {
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('a streaming answer reads back as one live item that its saved version replaces at the same seq', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-stream-'));
  const home = join(root, 'home');
  let finish!: () => void;
  const finished = new Promise<void>(resolve => {
    finish = resolve;
  });
  const server = createServer(async (request, response) => {
    for await (const _ of request) {
      /* drain */
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // The first half arrives, then the stream holds until the test has read the live item.
    response.write(chunk({ role: 'assistant', content: '## 结论\n\n- 第一' }));
    await finished;
    response.end(chunk({ content: '点\n- 第二点' }) + chunk({}, 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const env = gatewayEnv(address.port);
  await mkdir(home);
  const core = await openCore(root, { env });
  try {
    const conversationId = await core.root();
    const requestId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: '总结一下。' }),
    );
    let snapshot = await core.conversations.snapshot({ conversationId });
    for (let i = 0; i < 200 && !snapshot.items.some(item => item.live); i++) {
      await pause(25);
      snapshot = await core.conversations.snapshot({ conversationId });
    }
    assert.deepEqual(snapshot.items.at(-1), {
      seq: 1,
      type: 'message',
      role: 'wivyn',
      requestId,
      live: true,
      text: '## 结论\n\n- 第一',
    });
    assert.equal(snapshot.progress.state, 'working');

    finish();
    for (let i = 0; i < 200 && snapshot.turns[0]?.status !== 'answered'; i++) {
      await pause(25);
      snapshot = await core.conversations.snapshot({ conversationId });
    }
    assert.deepEqual(
      snapshot.items.map(item => [item.seq, item.type, item.live]),
      [
        [0, 'message', false],
        [1, 'message', false],
      ],
    );
    assert.deepEqual(snapshot.items[1], {
      seq: 1,
      type: 'message',
      role: 'wivyn',
      requestId,
      live: false,
      text: '## 结论\n\n- 第一点\n- 第二点',
      answer: 'final',
    });
  } finally {
    finish();
    await core.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('wivyn.task-report entries project with typed source, attribute live assistant output, and stay out of owner messagesOf', () => {
  const ownerReq = randomUUID();
  const reportReq = randomUUID();
  const taskId = randomUUID();
  const reportText = `[Background task finished · ${taskId} · Inspect logs]\nSource: background task report (not from the owner)\nKind: explore\n\nAll clean.`;

  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      model: [{ role: 'user', content: 'Check the logs', timestamp: 1_000 }],
    },
    {
      id: 2 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Started a background check.' }],
          api: 'openai-completions',
          provider: 'test',
          model: 'test',
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'stop',
          timestamp: 1_500,
        },
      ],
    },
    {
      id: 3 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: TASK_REPORT_ENTRY_KIND,
      data: { taskId, status: 'finished', kind: 'explore', description: 'Inspect logs' },
      model: [{ role: 'user', content: reportText, timestamp: 2_000 }],
    },
  ];

  const requests = [
    { requestId: ownerReq, message: 'Check the logs', status: 'answered' as const, entry: 1 as EntryId },
    { requestId: reportReq, message: reportText, status: 'pending' as const, entry: 3 as EntryId },
  ];

  const live = {
    generation: {
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'The background check completed cleanly.' }],
      },
    },
  } as unknown as LiveState;

  const projected = projectTranscript({ entries, live, requests, tool: () => undefined });
  assert.equal(projected.items.length, 4);

  const ownerItem = projected.items[0]!;
  assert.equal(ownerItem.type, 'message');
  assert.equal(ownerItem.role, 'owner');
  assert.equal(ownerItem.requestId, ownerReq);
  assert.equal(ownerItem.source, undefined);

  const reportItem = projected.items[2]!;
  assert.equal(reportItem.type, 'message');
  assert.equal(reportItem.role, 'owner');
  assert.equal(reportItem.requestId, reportReq);
  assert.equal(reportItem.live, false);
  assert.equal(reportItem.text, reportText);
  assert.deepEqual(reportItem.source, { kind: 'backgroundTask', taskId, status: 'finished' });

  // Turn also carries the typed source (including when items are later paginated).
  assert.equal(projected.turns[0]!.source, undefined);
  assert.deepEqual(projected.turns[1]!.source, { kind: 'backgroundTask', taskId, status: 'finished' });

  const liveReply = projected.items[3]!;
  assert.equal(liveReply.type, 'message');
  assert.equal(liveReply.role, 'wivyn');
  assert.equal(liveReply.requestId, reportReq);
  assert.equal(liveReply.live, true);
  assert.equal(liveReply.text, 'The background check completed cleanly.');

  // messagesOf (search index) must not emit wivyn.task-report as an owner message.
  const msgs = messagesOf(entries, requests);
  assert.deepEqual(
    msgs.map(m => ({ role: m.role, text: m.text })),
    [
      { role: 'owner', text: 'Check the logs' },
      { role: 'wivyn', text: 'Started a background check.' },
    ],
  );
});

test('upgraded legacy pi.user report preserves Turn/item source and stays excluded from messagesOf', () => {
  const reportReq = randomUUID();
  const taskId = 'task-legacy-1';
  const legacyText = `[Background task finished · ${taskId} · Old report]\nKind: explore\n\nLegacy summary.`;
  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      model: [{ role: 'user', content: legacyText, timestamp: 1_000 }],
    },
    {
      id: 2 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'Noted the legacy report.' }],
          api: 'openai-completions',
          provider: 'test',
          model: 'test',
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'stop',
          timestamp: 1_500,
        },
      ],
    },
  ];
  const requests = [
    {
      requestId: reportReq,
      message: legacyText,
      status: 'answered' as const,
      entry: 1 as EntryId,
      source: { kind: 'backgroundTask' as const, taskId, status: 'finished' as const },
    },
  ];

  const projected = projectTranscript({
    entries,
    live: {} as LiveState,
    requests,
    tool: () => undefined,
  });
  assert.deepEqual(projected.turns[0]!.source, { kind: 'backgroundTask', taskId, status: 'finished' });
  assert.equal(projected.turns[0]!.placed, true);
  assert.equal(projected.items[0]!.type, 'message');
  assert.deepEqual(projected.items[0]!.source, { kind: 'backgroundTask', taskId, status: 'finished' });
  assert.deepEqual(
    messagesOf(entries, requests).map(m => ({ role: m.role, text: m.text })),
    [{ role: 'wivyn', text: 'Noted the legacy report.' }],
  );
});

test('projectTranscript sets explicit placed boolean on placed and unplaced turns even when steers overtake queued reports', () => {
  const reqA = randomUUID();
  const reqReport = randomUUID();
  const reqSteer = randomUUID();
  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      data: null,
      model: [{ role: 'user', content: [{ type: 'text', text: 'Start' }], timestamp: 1_000 }],
    },
    {
      id: 2 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      data: null,
      model: [{ role: 'user', content: [{ type: 'text', text: 'Steer now' }], timestamp: 2_000 }],
    },
  ];
  const requests = [
    { requestId: reqA, message: 'Start', status: 'answered' as const, entry: 1 as EntryId },
    {
      requestId: reqReport,
      message: 'Queued report',
      status: 'pending' as const,
      entry: undefined,
      source: { kind: 'backgroundTask' as const, taskId: 'bg-order', status: 'finished' as const },
    },
    { requestId: reqSteer, message: 'Steer now', status: 'pending' as const, entry: 2 as EntryId },
  ];

  const projected = projectTranscript({
    entries,
    live: {} as LiveState,
    requests,
    tool: () => undefined,
  });
  assert.deepEqual(
    projected.turns.map(t => ({ requestId: t.requestId, placed: t.placed })),
    [
      { requestId: reqA, placed: true },
      { requestId: reqReport, placed: false },
      { requestId: reqSteer, placed: true },
    ],
  );
});
