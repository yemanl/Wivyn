import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  errorCode,
  SubmissionSchema,
  WAIT_AGENT_TOOL,
  WaitAgentDetailsSchema,
} from '@wivyn/protocol';
import { defineModule, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import * as telegramModule from './telegram.js';
import { runConversationTurn } from './telegram.js';

function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
  const user = [...messages].reverse().find(m => m.role === 'user');
  if (!user) return '';
  if (typeof user.content === 'string') return user.content;
  if (Array.isArray(user.content)) {
    const first = user.content.find(
      (b): b is { type: string; text?: string } =>
        typeof b === 'object' && b !== null && 'type' in b && b.type === 'text',
    );
    return first?.text ?? '';
  }
  return '';
}

test('Telegram new conversation uses durable admission, is owner-visible (not pulse), idempotent by requestId, and survives restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-tg-admit-new-'));
  let calls = 0;
  const model = await gateway((body, response) => {
    calls += 1;
    const text = lastUserText(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`TG reply #${calls}: ${text}`));
  });

  let ctx!: ModuleContext;
  const probe = () =>
    defineModule(c => ({
      name: 'probe-tg-new',
      start() {
        ctx = c;
      },
    }));

  let core = await openCore(root, { env: model.env(), extra: [probe()] });
  try {
    let createdId: string | null = null;
    const requestId =
      typeof telegramModule.telegramMessageRequestId === 'function'
        ? telegramModule.telegramMessageRequestId('chat-42', 101)
        : randomUUID();
    const reply = await runConversationTurn({
      ctx,
      text: 'Hello from Telegram',
      activeConversationId: null,
      onConversationCreated: async id => {
        createdId = id;
      },
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId,
    });

    assert.equal(reply, 'TG reply #1: Hello from Telegram');
    assert.ok(createdId, 'Telegram must create and report a conversationId');

    // Listed as an ordinary owner conversation, NOT a pulse exploration.
    const listed = await core.conversations.list({});
    assert.ok(
      listed.conversations.some(c => c.conversationId === createdId),
      'new Telegram conversation must appear in conversations.list()',
    );
    const workspace = (await ctx.use('conversations').workspaces()).find(
      w => w.conversationId === createdId,
    );
    assert.ok(workspace);
    assert.notEqual(workspace.origin, 'pulse');
    assert.equal((await core.pulse.explorations({})).explorations.length, 0);

    // Recorded in the Admissions ledger with the exact requestId.
    const requestIds = await ctx.use('conversations').requestIds(createdId);
    assert.deepEqual(requestIds, [requestId]);
    const snap = await core.conversations.snapshot({ conversationId: createdId });
    assert.equal(snap.turns.length, 1);
    assert.equal(snap.turns[0]!.requestId, requestId);
    assert.equal(snap.turns[0]!.status, 'answered');

    // Idempotent retry with the same requestId and payload reuses the admission without calling the model again.
    const retried = await runConversationTurn({
      ctx,
      text: 'Hello from Telegram',
      activeConversationId: createdId,
      onConversationCreated: async () => {
        assert.fail('must not recreate existing conversation');
      },
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId,
    });
    assert.equal(retried, 'TG reply #1: Hello from Telegram');
    assert.equal(calls, 1);
    assert.deepEqual(await ctx.use('conversations').requestIds(createdId), [requestId]);

    // Reusing the same requestId with different content rejects with request_id_conflict.
    await assert.rejects(
      runConversationTurn({
        ctx,
        text: 'Different Telegram message',
        activeConversationId: createdId,
        onConversationCreated: async () => {},
        replyTimeoutMs: 10_000,
        replyPollIntervalMs: 25,
        signal: new AbortController().signal,
        requestId,
      }),
      error => errorCode(error) === 'request_id_conflict',
    );

    // Survives restart without pulse aborting it, still listed as an owner conversation.
    await core.close();
    core = await openCore(root, { env: model.env(), extra: [probe()] });
    const afterRestart = await core.conversations.list({});
    assert.ok(afterRestart.conversations.some(c => c.conversationId === createdId));
    const snapAfter = await core.conversations.snapshot({ conversationId: createdId });
    assert.equal(snapAfter.turns.length, 1);
    assert.equal(snapAfter.turns[0]!.status, 'answered');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Telegram existing owner conversation admits requests and delivers only the reply for its own requestId', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-tg-admit-existing-'));
  let holdFirst = true;
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });
  let holdThird = false;
  let calls = 0;

  const heldResponses = new Set<import('node:http').ServerResponse>();
  const model = await gateway(async (body, response) => {
    calls += 1;
    const text = lastUserText(body.messages);
    if (text.includes('FIRST_HELD') && holdFirst) {
      await firstGate;
    }
    if (text.includes('THIRD_TIMEOUT') && holdThird) {
      heldResponses.add(response);
      response.once('close', () => heldResponses.delete(response));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Reply for [${text}]`));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-tg-existing',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    const rootId = await core.root();
    const firstRequestId = randomUUID();
    const telegramRequestId = randomUUID();

    // Start an unrelated turn A on the existing owner conversation and hold it in-flight.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: rootId,
        requestId: firstRequestId,
        message: 'FIRST_HELD',
      }),
    );
    await until(() => calls === 1);

    // While turn A is in-flight, submit Telegram turn B on the same existing owner conversation.
    const telegramPromise = runConversationTurn({
      ctx,
      text: 'TELEGRAM_TURN_B',
      activeConversationId: rootId,
      onConversationCreated: async () => {
        assert.fail('must reuse existing owner conversation');
      },
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: telegramRequestId,
    });

    // Wait until Telegram turn B is admitted into the Admissions ledger before releasing turn A.
    await until(async () => (await ctx.use('conversations').requestIds(rootId)).includes(telegramRequestId));
    holdFirst = false;
    releaseFirst();

    const telegramReply = await telegramPromise;
    assert.equal(telegramReply, 'Reply for [TELEGRAM_TURN_B]');
    assert.ok(!telegramReply.includes('FIRST_HELD'), 'must not deliver unrelated turn A reply');

    const snap = await settled(core, rootId);
    assert.deepEqual(
      snap.turns.map(t => t.requestId),
      [firstRequestId, telegramRequestId],
    );
    assert.deepEqual(
      snap.turns.map(t => t.status),
      ['answered', 'answered'],
    );
    assert.deepEqual(await ctx.use('conversations').requestIds(rootId), [
      firstRequestId,
      telegramRequestId,
    ]);

    // A timed-out Telegram turn C must return the timeout notice, never an earlier turn's reply.
    holdThird = true;
    const timeoutReply = await runConversationTurn({
      ctx,
      text: 'THIRD_TIMEOUT',
      activeConversationId: rootId,
      onConversationCreated: async () => {},
      replyTimeoutMs: 150,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: randomUUID(),
    });
    assert.match(timeoutReply, /Still working on that/);
    assert.ok(!timeoutReply.includes('TELEGRAM_TURN_B'));
  } finally {
    holdFirst = false;
    releaseFirst();
    for (const res of heldResponses) res.destroy();
    await model.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Telegram migrates away from a legacy pulse activeConversationId and persists the new owner conversation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-tg-legacy-pulse-'));
  const model = await gateway((body, response) => {
    const text = lastUserText(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Owner reply: ${text}`));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-tg-legacy-pulse',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    const legacyPulseId = randomUUID();
    await ctx.use('conversations').exploration({
      conversationId: legacyPulseId,
      cwd: root,
      title: 'Telegram',
    });

    const createdIds: string[] = [];
    let activeConversationId: string | null = legacyPulseId;

    const firstReply = await runConversationTurn({
      ctx,
      text: 'First after upgrade',
      activeConversationId,
      onConversationCreated: async id => {
        createdIds.push(id);
        activeConversationId = id;
      },
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: randomUUID(),
    });

    assert.equal(firstReply, 'Owner reply: First after upgrade');
    assert.equal(createdIds.length, 1);
    const migratedId = createdIds[0]!;
    assert.notEqual(migratedId, legacyPulseId);
    assert.equal(activeConversationId, migratedId);
    assert.deepEqual(await ctx.use('conversations').requestIds(legacyPulseId), []);
    assert.ok(
      (await core.conversations.list({})).conversations.some(c => c.conversationId === migratedId),
    );

    // Second message uses the updated activeConversationId and does not create another conversation.
    const secondReply = await runConversationTurn({
      ctx,
      text: 'Second after upgrade',
      activeConversationId,
      onConversationCreated: async () => {
        assert.fail('must reuse migrated owner conversation');
      },
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: randomUUID(),
    });

    assert.equal(secondReply, 'Owner reply: Second after upgrade');
    assert.equal((await ctx.use('conversations').requestIds(migratedId)).length, 2);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('telegramMessageRequestId derives stable distinct UUIDs per chatId and messageId', () => {
  const fn = telegramModule.telegramMessageRequestId;
  assert.equal(typeof fn, 'function');
  const idA1 = fn('chat-42', 101);
  assert.equal(idA1, fn('chat-42', 101));
  assert.notEqual(idA1, fn('chat-42', 102));
  assert.notEqual(idA1, fn('chat-99', 101));
  assert.match(idA1, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('requestResult does not leak a mid-run steer reply or tool results into the steered request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-req-result-steer-'));
  let releaseToolA: () => void = () => {};
  const toolAGate = new Promise<void>(resolve => {
    releaseToolA = resolve;
  });
  let toolAStarted = false;

  const model = await gateway((body, response) => {
    let lastUserIndex = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i]!.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    const text = lastUserText(body.messages);
    const toolResultsSinceUser = body.messages.slice(lastUserIndex + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (text.includes('REQUEST_A') && toolResultsSinceUser.length === 0) {
      response.end(
        toolCalls({
          id: 'call_steer_a',
          name: WAIT_AGENT_TOOL,
          arguments: {
            targets: ['11111111-1111-4111-8111-111111111111'],
          },
        }),
      );
      return;
    }
    if (text.includes('STEER_B') && toolResultsSinceUser.length === 0) {
      response.end(
        toolCalls({
          id: 'call_steer_b',
          name: WAIT_AGENT_TOOL,
          arguments: {
            targets: ['22222222-2222-4222-8222-222222222222'],
          },
        }),
      );
      return;
    }
    response.end(streamed('Final answer for STEER_B'));
  });

  type ToolDetails = NonNullable<Awaited<ReturnType<ModuleTool['execute']>>['details']>;
  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-steer-result',
        start() {
          ctx = c;
        },
        wraps: [
          {
            kind: 'tool' as const,
            tool: WAIT_AGENT_TOOL,
            wrap: (tool: ModuleTool): ModuleTool => ({
              ...tool,
              async execute(rawArgs) {
                const args = rawArgs as { targets?: string[] };
                if (args.targets?.[0] === '11111111-1111-4111-8111-111111111111') {
                  toolAStarted = true;
                  await toolAGate;
                  const details = WaitAgentDetailsSchema.parse({
                    status: {
                      '11111111-1111-4111-8111-111111111111': {
                        status: 'completed',
                        stagedBranch: 't-branch-A',
                      },
                    },
                    timed_out: false,
                    stagedBranches: ['t-branch-A'],
                  }) as ToolDetails;
                  return { output: [{ type: 'text', text: 'Tool A done' }], details };
                }
                const details = WaitAgentDetailsSchema.parse({
                  status: {
                    '22222222-2222-4222-8222-222222222222': {
                      status: 'completed',
                      stagedBranch: 't-branch-B',
                    },
                  },
                  timed_out: false,
                  stagedBranches: ['t-branch-B'],
                }) as ToolDetails;
                return { output: [{ type: 'text', text: 'Tool B done' }], details };
              },
            }),
          },
        ],
      })),
    ],
  });

  try {
    const rootId = await core.root();
    const reqA = randomUUID();
    const reqB = randomUUID();

    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: rootId,
        requestId: reqA,
        message: 'REQUEST_A',
      }),
    );
    await until(() => toolAStarted);

    // Queue a steer while Request A's tool is executing; Pi Durable places it at postTools and shares answer.
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: rootId,
        requestId: reqB,
        message: 'STEER_B',
        mode: 'steer',
      }),
    );
    releaseToolA();

    await settled(core, rootId);

    const resA = await ctx.use('conversations').requestResult(rootId, reqA);
    const resB = await ctx.use('conversations').requestResult(rootId, reqB);

    assert.equal(resA.status, 'answered');
    assert.ok(!resA.reply.includes('STEER_B'), 'request A must not leak steer B reply');
    assert.deepEqual(
      resA.toolResults.map(t => (t.details as { stagedBranches?: string[] })?.stagedBranches?.[0]),
      ['t-branch-A'],
    );

    assert.equal(resB.status, 'answered');
    assert.equal(resB.reply, 'Final answer for STEER_B');
    assert.deepEqual(
      resB.toolResults.map(t => (t.details as { stagedBranches?: string[] })?.stagedBranches?.[0]),
      ['t-branch-B'],
    );
  } finally {
    releaseToolA();
    await model.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
