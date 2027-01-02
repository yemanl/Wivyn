import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema } from '@wivyn/protocol';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { outcomes } from '../../testing/outcomes.js';

type Body = { model: string; messages: { role: string; content: unknown }[] };

const submission = (conversationId: string, message: string) =>
  SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message });

test('conversations.fork keeps the selected turn inclusively, drops later turns, preserves cwd/model/thinking, and leaves disk files untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fork-'));
  const projectDir = await realpath(await mkdtemp(join(root, 'proj-')));
  const appFile = join(projectDir, 'app.ts');
  await writeFile(appFile, 'export const v = 0;\n');

  const seenBodies: Body[] = [];
  const server = await gateway((body: Body, res) => {
    seenBodies.push(body);
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (lastUser.includes('TURN_1')) {
      if (!toolMsgs.length) {
        res.end(
          toolCalls({
            id: 'w1',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: app.ts\n@@\n-export const v = 0;\n+export const v = 1;\n*** End Patch',
            },
          }),
        );
      } else {
        res.end(streamed('Turn 1 answer.'));
      }
      return;
    }

    if (lastUser.includes('TURN_2')) {
      if (!toolMsgs.length) {
        res.end(
          toolCalls({
            id: 'w2',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: app.ts\n@@\n-export const v = 1;\n+export const v = 2;\n*** End Patch',
            },
          }),
        );
      } else {
        res.end(streamed('Turn 2 answer.'));
      }
      return;
    }

    res.end(streamed('Fork follow-up answer.'));
  });

  const core = await openCore(root);
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl,
        apiKey: 'offline-test-key',
        models: [
          { id: 'default-m', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
          {
            id: 'custom-reasoner',
            contextWindow: 128_000,
            maxTokens: 8_192,
            reasoning: true,
            thinking: 'low',
            images: false,
          },
        ],
      },
      defaultModel: 'default-m',
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    const convId = await core.root();
    await core.conversations.update({ action: 'rename', conversationId: convId, title: '主线对话' });
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectDir });
    await core.models.choose({
      conversationId: convId,
      provider: 'wivyn-gateway',
      modelId: 'custom-reasoner',
      thinking: 'high',
    });

    const r1 = submission(convId, 'TURN_1');
    await core.conversations.submit(r1);
    await settled(core, convId);

    const r2 = submission(convId, 'TURN_2');
    await core.conversations.submit(r2);
    await settled(core, convId);

    assert.equal(await readFile(appFile, 'utf8'), 'export const v = 2;\n');

    // Fork from Turn 1: should include Turn 1 (user + tool + assistant) and drop Turn 2.
    const forked = await core.conversations.fork({ conversationId: convId, requestId: r1.requestId });
    assert.notEqual(forked.conversationId, convId);
    assert.equal(forked.title, '主线对话（分支）');
    assert.equal(forked.project?.cwd, projectDir);

    // Default `select` is true.
    const listed = await core.conversations.list({});
    assert.equal(listed.selectedConversationId, forked.conversationId);

    // Disk files are untouched.
    assert.equal(await readFile(appFile, 'utf8'), 'export const v = 2;\n');

    // Forked snapshot has Turn 1 user + tool + assistant, and no Turn 2.
    const forkedSnap = await core.conversations.snapshot({ conversationId: forked.conversationId });
    assert.deepEqual(outcomes(forkedSnap), [
      {
        requestId: r1.requestId,
        message: 'TURN_1',
        durable: true,
        outcome: { status: 'answered', answer: 'Turn 1 answer.' },
      },
    ]);
    assert.ok(forkedSnap.items.some(item => item.type === 'tool' && item.name === 'apply_patch'));
    assert.ok(
      forkedSnap.items.some(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Turn 1 answer.'),
      ),
    );
    assert.ok(
      !forkedSnap.items.some(
        item => item.type === 'message' && item.role === 'owner' && item.text.includes('TURN_2'),
      ),
    );

    // Original conversation still has both turns.
    const origSnap = await core.conversations.snapshot({ conversationId: convId });
    assert.equal(outcomes(origSnap).length, 2);

    // Model and thinkingLevel are preserved on the forked conversation.
    const forkedComposer = await core.models.composer({ conversationId: forked.conversationId });
    assert.equal(forkedComposer.current, 'custom-reasoner');
    assert.equal(forkedComposer.thinking, 'high');

    // Follow-up in the forked conversation sees Turn 1 in history, not Turn 2, and uses the preserved model.
    seenBodies.length = 0;
    const r3 = submission(forked.conversationId, 'FORK_FOLLOWUP');
    await core.conversations.submit(r3);
    await settled(core, forked.conversationId);
    assert.equal(seenBodies.length, 1);
    assert.equal(seenBodies[0]!.model, 'custom-reasoner');
    const historyText = JSON.stringify(seenBodies[0]!.messages);
    assert.ok(historyText.includes('TURN_1'));
    assert.ok(historyText.includes('Turn 1 answer.'));
    assert.ok(!historyText.includes('TURN_2'));
    assert.ok(!historyText.includes('Turn 2 answer.'));

    // Forking from the latest turn (Turn 2) keeps both Turn 1 and Turn 2, honors custom title and select: false.
    const forkedLatest = await core.conversations.fork({
      conversationId: convId,
      requestId: r2.requestId,
      title: '自定义分支标题',
      select: false,
    });
    assert.equal(forkedLatest.title, '自定义分支标题');
    assert.equal((await core.conversations.list({})).selectedConversationId, forked.conversationId);
    const latestSnap = await core.conversations.snapshot({ conversationId: forkedLatest.conversationId });
    assert.deepEqual(outcomes(latestSnap), [
      {
        requestId: r1.requestId,
        message: 'TURN_1',
        durable: true,
        outcome: { status: 'answered', answer: 'Turn 1 answer.' },
      },
      {
        requestId: r2.requestId,
        message: 'TURN_2',
        durable: true,
        outcome: { status: 'answered', answer: 'Turn 2 answer.' },
      },
    ]);

    // Rewind still uses exclusive cut-before-requestId behavior.
    const preview = await core.rewind.preview({ conversationId: convId, requestId: r2.requestId });
    const rewound = await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: r2.requestId,
      previewToken: preview.previewToken,
      mode: 'conversation_only',
    });
    const rewoundSnap = await core.conversations.snapshot({ conversationId: rewound.forkedConversationId });
    assert.deepEqual(outcomes(rewoundSnap), [
      {
        requestId: r1.requestId,
        message: 'TURN_1',
        durable: true,
        outcome: { status: 'answered', answer: 'Turn 1 answer.' },
      },
    ]);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('conversations.fork rejects unknown_request, conversation_archived, conversation_busy, and clamps long titles to 100 chars', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fork-errors-'));
  let hold = false;
  let calls = 0;
  const server = await gateway((_body, res) => {
    calls++;
    if (hold) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(chunk({ role: 'assistant', content: 'Working...' }, null));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('Done.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = await core.root();
    const longTitle = 'A'.repeat(100);
    await core.conversations.update({ action: 'rename', conversationId: convId, title: longTitle });

    const r1 = submission(convId, 'Hello');
    await core.conversations.submit(r1);
    await settled(core, convId);

    // Default title clamps to 100 chars while preserving suffix.
    const clamped = await core.conversations.fork({
      conversationId: convId,
      requestId: r1.requestId,
      select: false,
    });
    assert.equal(clamped.title.length, 100);
    assert.ok(clamped.title.endsWith('（分支）'));

    // Unknown request rejects with unknown_request.
    await assert.rejects(
      core.conversations.fork({
        conversationId: convId,
        requestId: SubmissionSchema.shape.requestId.parse(randomUUID()),
      }),
      err => errorCode(err) === 'unknown_request',
    );

    // Busy conversation rejects with conversation_busy.
    hold = true;
    const r2 = submission(convId, 'Hold this turn');
    await core.conversations.submit(r2);
    await until(() => calls === 2);
    await assert.rejects(
      core.conversations.fork({ conversationId: convId, requestId: r1.requestId }),
      err => errorCode(err) === 'conversation_busy',
    );
    await core.conversations.cancel({ conversationId: convId, requestId: r2.requestId });
    await settled(core, convId);

    // Archived conversation rejects with conversation_archived.
    await core.conversations.update({ action: 'archive', conversationId: convId, archived: true });
    await assert.rejects(
      core.conversations.fork({ conversationId: convId, requestId: r1.requestId }),
      err => errorCode(err) === 'conversation_archived',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('conversations.fork and rewind cut cleanly at a steer stopped before reaching history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-fork-unplaced-'));
  let held = false;
  const server = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!held) {
      held = true;
      res.write(chunk({ role: 'assistant', content: 'Working...' }, null));
      return;
    }
    res.end(streamed('Done.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = await core.root();
    const live = submission(convId, 'Live turn');
    await core.conversations.submit(live);
    await until(() => held);
    const steer = { ...submission(convId, 'Are you stuck?'), mode: 'steer' as const };
    await core.conversations.submit(steer);
    await core.conversations.cancel({ conversationId: convId, requestId: live.requestId });
    const source = await settled(core, convId);
    assert.ok(outcomes(source).some(item => item.requestId === steer.requestId));

    // 1. Fork at a trailing unplaced steer keeps the prior placed turn.
    const tailFork = await core.conversations.fork({
      conversationId: convId,
      requestId: steer.requestId,
      select: false,
    });
    const tailIds = outcomes(
      await core.conversations.snapshot({ conversationId: tailFork.conversationId }),
    ).map(item => item.requestId);
    assert.deepEqual(tailIds, [live.requestId]);

    // 2. After another placed turn arrives, both fork (inclusive) and rewind (exclusive) at the middle unplaced steer
    //    cut strictly before the later placed turn without keeping it.
    const later = submission(convId, 'Later turn');
    await core.conversations.submit(later);
    await settled(core, convId);

    const midFork = await core.conversations.fork({
      conversationId: convId,
      requestId: steer.requestId,
      select: false,
    });
    const midForkIds = outcomes(
      await core.conversations.snapshot({ conversationId: midFork.conversationId }),
    ).map(item => item.requestId);
    assert.deepEqual(midForkIds, [live.requestId]);

    const preview = await core.rewind.preview({ conversationId: convId, requestId: steer.requestId });
    assert.equal(preview.undoneTurns, 2);
    const rewound = await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: steer.requestId,
      previewToken: preview.previewToken,
      mode: 'conversation_only',
    });
    const rewoundIds = outcomes(
      await core.conversations.snapshot({ conversationId: rewound.forkedConversationId }),
    ).map(item => item.requestId);
    assert.deepEqual(rewoundIds, [live.requestId]);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
