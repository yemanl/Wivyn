import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, streamed, until } from '../../testing/core.js';

function lengthText(text: string) {
  return chunk({ role: 'assistant', content: text }) + chunk({}, 'length') + 'data: [DONE]\n\n';
}

function lengthToolCall(call: { id: string; name: string; rawArguments: string }, prefixText?: string) {
  const prefix = prefixText ? chunk({ role: 'assistant', content: prefixText }) : '';
  return (
    prefix +
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.rawArguments },
        },
      ],
    }) +
    chunk({}, 'length') +
    'data: [DONE]\n\n'
  );
}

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

test('automation agent runs (new and existing conversation) go through admission ledger and are not pulse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-admit-'));
  const model = await gateway((body, response) => {
    const text = lastUserText(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Automation result for: ${text}`));
  });

  let ctx!: ModuleContext;
  let core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-admit',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // 1. New automation conversation (conversationId omitted)
    const freshAuto = await core.automations.create({
      name: 'Morning Health Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check build status',
      respectQuietHours: false,
    });
    const freshRun = await core.automations.runNow({ id: freshAuto.id });
    assert.equal(freshRun.status, 'succeeded');
    assert.ok(freshRun.conversationId);
    assert.equal(freshRun.summary, 'Automation result for: Check build status');

    const listed = await core.conversations.list({});
    const createdMeta = listed.conversations.find(c => c.conversationId === freshRun.conversationId);
    assert.ok(createdMeta, 'new automation conversation must be visible in conversations.list()');
    assert.equal(createdMeta.title, 'Morning Health Check');

    const workspace = (await ctx.use('conversations').workspaces()).find(
      w => w.conversationId === freshRun.conversationId,
    );
    assert.ok(workspace);
    assert.notEqual(workspace.origin, 'pulse');
    assert.equal((await core.pulse.explorations({})).explorations.length, 0);

    const freshRequestIds = await ctx.use('conversations').requestIds(freshRun.conversationId);
    assert.equal(freshRequestIds.length, 1);
    const freshSnap = await core.conversations.snapshot({ conversationId: freshRun.conversationId });
    assert.equal(freshSnap.turns.length, 1);
    assert.equal(freshSnap.turns[0]!.requestId, freshRequestIds[0]);
    assert.equal(freshSnap.turns[0]!.status, 'answered');

    // 2. Existing owner conversation (root conversation) gets an admitted request
    const rootId = await core.root();
    const existingAuto = await core.automations.create({
      name: 'Existing Thread Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Report status in existing conversation',
      conversationId: rootId,
      respectQuietHours: false,
    });
    const existingRun = await core.automations.runNow({ id: existingAuto.id });
    assert.equal(existingRun.status, 'succeeded');
    assert.equal(existingRun.conversationId, rootId);
    assert.equal(existingRun.summary, 'Automation result for: Report status in existing conversation');

    const rootRequestIds = await ctx.use('conversations').requestIds(rootId);
    assert.equal(rootRequestIds.length, 1);
    const rootSnap = await core.conversations.snapshot({ conversationId: rootId });
    assert.equal(rootSnap.turns.length, 1);
    assert.equal(rootSnap.turns[0]!.requestId, rootRequestIds[0]);
    assert.equal(rootSnap.turns[0]!.status, 'answered');

    // Survives restart without pulse aborting the automation conversation
    await core.close();
    core = await openCore(root, { env: model.env() });
    const listedAfter = await core.conversations.list({});
    assert.ok(listedAfter.conversations.some(c => c.conversationId === freshRun.conversationId));
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automation agent run records failed on provider failure and on cancelled/aborted turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-fail-'));
  let mode: 'fail' | 'hold' = 'fail';
  let calls = 0;

  const heldResponses = new Set<import('node:http').ServerResponse>();
  const model = await gateway((_body, response) => {
    calls += 1;
    if (mode === 'fail') {
      response.writeHead(401);
      response.end(JSON.stringify({ error: { message: 'auth_failed', type: 'authentication_error' } }));
      return;
    }
    // hold: leave response open until cancelled or cleanup
    heldResponses.add(response);
    response.once('close', () => heldResponses.delete(response));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-fail',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // Provider failure -> failed
    const failAuto = await core.automations.create({
      name: 'Failing Job',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Trigger provider error',
      respectQuietHours: false,
    });
    const failedRun = await core.automations.runNow({ id: failAuto.id });
    assert.equal(failedRun.status, 'failed');
    assert.ok(failedRun.conversationId);
    assert.match(failedRun.error ?? '', /^agent_turn_/);

    // Cancelled / aborted turn -> failed
    mode = 'hold';
    const rootId = await core.root();
    const cancelAuto = await core.automations.create({
      name: 'Cancellable Job',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Hold until cancelled',
      conversationId: rootId,
      respectQuietHours: false,
    });
    const callsBefore = calls;
    const runPromise = core.automations.runNow({ id: cancelAuto.id });
    await until(() => calls > callsBefore);
    await until(async () => (await ctx.use('conversations').requestIds(rootId)).length === 1);
    const requestId = (await ctx.use('conversations').requestIds(rootId))[0]!;
    await core.conversations.cancel({ conversationId: rootId, requestId });

    const cancelledRun = await runPromise;
    assert.equal(cancelledRun.status, 'failed');
    assert.equal(cancelledRun.conversationId, rootId);
    assert.equal(cancelledRun.error, 'agent_turn_aborted');
  } finally {
    for (const res of heldResponses) res.destroy();
    await model.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automation targeting a legacy pulse conversation fails cleanly without appending to pulse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-legacy-pulse-'));
  let modelCalls = 0;
  const model = await gateway((_body, response) => {
    modelCalls += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Should not run on pulse'));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-legacy-pulse',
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
      title: 'Legacy Pulse Job',
    });

    const auto = await core.automations.create({
      name: 'Legacy Pulse Target',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Do not run in pulse',
      conversationId: legacyPulseId,
      respectQuietHours: false,
    });
    const run = await core.automations.runNow({ id: auto.id });
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'invalid_automation_conversation');
    assert.equal(modelCalls, 0);
    assert.deepEqual(await ctx.use('conversations').requestIds(legacyPulseId), []);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('agent routine fails cleanly on length truncation without leaking partial or pre-tool narration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-agent-trunc-'));
  type Scenario = 'text_truncated' | 'tool_call_truncated' | 'pre_tool_narration_then_truncated';
  let scenario: Scenario = 'text_truncated';

  const model = await gateway((body, response) => {
    let lastUserIndex = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i]!.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    const toolResults = body.messages.slice(lastUserIndex + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (scenario === 'text_truncated') {
      response.end(lengthText('Partial report cut off by token limit...'));
      return;
    }

    if (scenario === 'tool_call_truncated') {
      response.end(
        lengthToolCall(
          {
            id: 'call_cut_mid_args',
            name: 'read',
            rawArguments: '{"path":"src/',
          },
          'Checking one more detail before finishing...',
        ),
      );
      return;
    }

    // pre_tool_narration_then_truncated
    if (toolResults.length === 0) {
      const chunk1 = `data: ${JSON.stringify({
        id: 'chatcmpl-pre',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test-model',
        choices: [{ index: 0, delta: { role: 'assistant', content: 'INTERNAL_PRE_TOOL_NARRATION_MUST_NOT_LEAK' }, finish_reason: null }],
      })}\n\n`;
      const chunk2 = `data: ${JSON.stringify({
        id: 'chatcmpl-pre',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test-model',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_pre_narration_fail',
                  type: 'function',
                  function: {
                    name: 'read',
                    arguments: JSON.stringify({ path: 'missing.txt' }),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`;
      const chunk3 = `data: ${JSON.stringify({
        id: 'chatcmpl-pre',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'test-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      })}\n\ndata: [DONE]\n\n`;
      response.end(chunk1 + chunk2 + chunk3);
      return;
    }
    response.end(lengthText('TRUNCATED_PARTIAL_TAIL_MUST_NOT_LEAK'));
  });

  const core = await openCore(root, { env: model.env() });
  try {
    const regularAuto = await core.automations.create({
      name: 'Truncated Regular Agent',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Run regular agent turn',
      respectQuietHours: false,
    });

    // 1. Final text reply truncated -> failed, no partial reply delivered.
    scenario = 'text_truncated';
    const textTruncRun = await core.automations.runNow({ id: regularAuto.id });
    assert.equal(textTruncRun.status, 'failed');
    assert.equal(textTruncRun.error, 'agent_turn_truncated_text');
    assert.equal(textTruncRun.summary, null);
    assert.equal(textTruncRun.stdout, null);

    // 2. Incomplete tool call truncated -> failed, no partial reply delivered.
    scenario = 'tool_call_truncated';
    const toolTruncRun = await core.automations.runNow({ id: regularAuto.id });
    assert.equal(toolTruncRun.status, 'failed');
    assert.equal(toolTruncRun.error, 'agent_turn_truncated_tool_call');
    assert.equal(toolTruncRun.summary, null);
    assert.equal(toolTruncRun.stdout, null);

    // 3. Pre-tool narration followed by truncated failure -> neither narration nor partial text leaks.
    scenario = 'pre_tool_narration_then_truncated';
    const narrationFailRun = await core.automations.runNow({ id: regularAuto.id });
    assert.equal(narrationFailRun.status, 'failed');
    assert.equal(narrationFailRun.error, 'agent_turn_truncated_text');
    assert.equal(narrationFailRun.summary, null);
    assert.equal(narrationFailRun.stdout, null);
    const narrationEvent = core.events.find(
      ev =>
        ev.module === 'automations' &&
        ev.event === 'runCompleted' &&
        (ev.payload as { id?: string }).id === narrationFailRun.id,
    );
    assert.ok(narrationEvent);
    const narrationPayload = narrationEvent.payload as { summary: string | null; stdout: string | null };
    assert.equal(narrationPayload.summary, null);
    assert.equal(narrationPayload.stdout, null);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
