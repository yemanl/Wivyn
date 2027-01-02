import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  NoticeSchema,
  SubmissionSchema,
  type ActivityEvent,
  type Notice,
} from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until, type TestCore } from '../../testing/core.js';
import { runConversationTurn } from '../channels/telegram.js';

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

function notices(core: TestCore): Notice[] {
  return core.events
    .filter(event => event.module === 'notifications' && event.event === 'posted')
    .map(event => NoticeSchema.parse(event.payload));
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

test('text truncation settles as failed, keeps visible text, agrees across snapshot/activity/requestResult/notifications, and survives reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-trunc-text-'));
  const server = await gateway((body, response) => {
    const prompt = lastUserText(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (prompt.includes('NORMAL')) {
      response.end(streamed('Complete normal answer.'));
      return;
    }
    response.end(lengthText('Step 1: inspect the entry point.'));
  });

  let ctx!: ModuleContext;
  const probe = () =>
    defineModule(c => ({
      name: 'probe-trunc-text',
      start() {
        ctx = c;
      },
    }));

  let core = await openCore(root, { env: server.env(), extra: [probe()] });
  try {
    const conversationId = await core.root();
    const { streamId } = await core.activity.attach({ conversationId });
    const activityEvents: ActivityEvent[] = [];

    // 1. Normal stop is still answered.
    const normalReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: normalReq, message: 'NORMAL' }),
    );
    const normalSnap = await settled(core, conversationId);
    assert.equal(normalSnap.turns[0]?.status, 'answered');
    const normalResult = await ctx.use('conversations').requestResult(conversationId, normalReq);
    assert.equal(normalResult.status, 'answered');
    assert.equal(normalResult.truncation, undefined);
    assert.equal(normalResult.reply, 'Complete normal answer.');

    // 2. Truncated text turn must not settle as answered.
    const truncReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: truncReq,
        message: 'Give me a three-step plan.',
      }),
    );
    const snap = await settled(core, conversationId);
    const truncTurn = snap.turns.find(t => t.requestId === truncReq);
    assert.equal(truncTurn?.status, 'failed');

    // Truncated text stays visible as a committed partial item, followed by error.
    const turnItems = snap.items.filter(item => item.requestId === truncReq);
    const partial = turnItems.find(item => item.type === 'partial');
    assert.ok(partial && partial.type === 'partial' && !partial.live);
    assert.equal(partial.text, 'Step 1: inspect the entry point.');
    assert.ok(turnItems.some(item => item.type === 'error' && !item.live && item.code === 'provider_failed'));
    assert.equal(
      turnItems.some(item => item.type === 'message' && item.role === 'wivyn'),
      false,
      'truncated text must not project as a completed wivyn message',
    );

    // conversations.turns() and requestResult() agree.
    const turns = await ctx.use('conversations').turns(conversationId);
    assert.equal(turns.find(t => t.requestId === truncReq)?.status, 'failed');
    const result = await ctx.use('conversations').requestResult(conversationId, truncReq);
    assert.equal(result.status, 'failed');
    assert.equal(result.truncation, 'text');
    assert.equal(result.reply, 'Step 1: inspect the entry point.');

    // Live activity stream agrees.
    await until(async () => {
      activityEvents.push(...(await core.activity.poll({ streamId })));
      return activityEvents.some(
        ev =>
          ev.kind !== 'resync_required' &&
          ev.projection.requests.some(r => r.requestId === truncReq && r.status === 'failed'),
      );
    }, 'live activity did not report failed for truncated turn');
    const lastLive = [...activityEvents]
      .reverse()
      .find(ev => ev.kind !== 'resync_required');
    assert.ok(lastLive);
    assert.equal(lastLive.projection.status, 'failed');

    // Reconnect activity snapshot agrees.
    const reattached = await core.activity.attach({ conversationId });
    const reconnectEvents = await core.activity.poll({ streamId: reattached.streamId });
    const reconnectSnap = reconnectEvents.find(ev => ev.kind === 'snapshot');
    assert.ok(reconnectSnap && reconnectSnap.kind === 'snapshot');
    assert.equal(reconnectSnap.projection.status, 'failed');
    assert.equal(
      reconnectSnap.projection.requests.find(r => r.requestId === truncReq)?.status,
      'failed',
    );

    // Notifications announces failed (not completed) for the truncated turn.
    await until(
      () => notices(core).some(n => n.requestId === truncReq),
      'notification not emitted for truncated turn',
    );
    const truncNotice = notices(core).find(n => n.requestId === truncReq);
    assert.equal(truncNotice?.kind, 'failed');

    // Restart / reopen preserves the truncated outcome and visible text.
    await core.close();
    core = await openCore(root, { env: server.env(), extra: [probe()] });
    const reopened = await core.conversations.snapshot({ conversationId });
    assert.equal(reopened.turns.find(t => t.requestId === truncReq)?.status, 'failed');
    assert.deepEqual(
      reopened.items.filter(item => item.requestId === truncReq),
      turnItems,
    );
    const reopenedResult = await ctx.use('conversations').requestResult(conversationId, truncReq);
    assert.equal(reopenedResult.status, 'failed');
    assert.equal(reopenedResult.truncation, 'text');
    assert.equal(reopenedResult.reply, 'Step 1: inspect the entry point.');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('incomplete tool call truncation never executes the tool, marks it error, and preserves earlier successful tool calls without re-running them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-trunc-tool-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  let modelCalls = 0;

  const server = await gateway((body, response) => {
    modelCalls++;
    const prompt = lastUserText(body.messages);
    let lastUserIndex = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i]?.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    const toolResultsCount = body.messages
      .slice(lastUserIndex + 1)
      .filter(m => m.role === 'tool').length;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (prompt.includes('DIRECT_INCOMPLETE_TOOL')) {
      response.end(
        lengthToolCall(
          {
            id: 'call_cut_direct',
            name: 'apply_patch',
            rawArguments: '{"patch":"*** Begin Patch\\n*** Add File: never-written.txt\\n+cut off',
          },
          'Starting write...',
        ),
      );
      return;
    }

    // Multi-step turn: round 1 writes step1.txt via bash/write, round 2 is truncated mid-tool-call.
    if (toolResultsCount === 0) {
      response.end(
        toolCalls({
          id: 'call_step1',
          name: 'apply_patch',
          arguments: { patch: '*** Begin Patch\n*** Add File: step1.txt\n+step 1 ok\n*** End Patch' },
        }),
      );
      return;
    }
    response.end(
      lengthToolCall({
        id: 'call_step2_cut',
        name: 'apply_patch',
        rawArguments: '{"patch":"*** Begin Patch\\n*** Add File: step2.txt\\n+truncated',
      }),
    );
  });

  let ctx!: ModuleContext;
  const probe = () =>
    defineModule(c => ({
      name: 'probe-trunc-tool',
      start() {
        ctx = c;
      },
    }));

  const core = await openCore(root, { env: server.env(), extra: [probe()] });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });

    // Case A: direct incomplete tool call
    const directReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: directReq,
        message: 'DIRECT_INCOMPLETE_TOOL',
      }),
    );
    const snapA = await settled(core, conversationId);
    assert.equal(snapA.turns.find(t => t.requestId === directReq)?.status, 'failed');
    const neverWritten = await access(join(project, 'never-written.txt')).then(
      () => true,
      () => false,
    );
    assert.equal(neverWritten, false, 'incomplete truncated tool call must never write target file');

    const directItems = snapA.items.filter(i => i.requestId === directReq);
    assert.ok(directItems.some(i => i.type === 'partial' && i.text === 'Starting write...'));
    const directTool = directItems.find(i => i.type === 'tool' && i.callId === 'call_cut_direct');
    assert.ok(directTool && directTool.type === 'tool');
    assert.equal(directTool.status, 'error');
    assert.match(directTool.output, /truncated/i);

    const directResult = await ctx.use('conversations').requestResult(conversationId, directReq);
    assert.equal(directResult.status, 'failed');
    assert.equal(directResult.truncation, 'tool_call');
    assert.equal(directResult.toolResults.length, 0);

    // Case B: earlier successful tool call followed by length-truncated second tool call in same turn
    const callsBefore = modelCalls;
    const multiReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: multiReq,
        message: 'Write step1.txt then step2.txt.',
      }),
    );
    const snapB = await settled(core, conversationId);
    assert.equal(snapB.turns.find(t => t.requestId === multiReq)?.status, 'failed');
    assert.equal(modelCalls - callsBefore, 2, 'must not retry/re-run earlier successful tool call');

    const step1Content = await readFile(join(project, 'step1.txt'), 'utf8');
    assert.equal(step1Content, 'step 1 ok\n');
    const step2Exists = await access(join(project, 'step2.txt')).then(
      () => true,
      () => false,
    );
    assert.equal(step2Exists, false, 'second truncated tool call must not execute');

    const multiItems = snapB.items.filter(i => i.requestId === multiReq);
    const step1Tool = multiItems.find(i => i.type === 'tool' && i.callId === 'call_step1');
    const step2Tool = multiItems.find(i => i.type === 'tool' && i.callId === 'call_step2_cut');
    assert.ok(step1Tool && step1Tool.type === 'tool' && step1Tool.status === 'done');
    assert.ok(step2Tool && step2Tool.type === 'tool' && step2Tool.status === 'error');

    const multiResult = await ctx.use('conversations').requestResult(conversationId, multiReq);
    assert.equal(multiResult.status, 'failed');
    assert.equal(multiResult.truncation, 'tool_call');
    assert.equal(multiResult.toolResults.length, 1);
    assert.equal(multiResult.toolResults[0]?.callId, 'call_step1');
    assert.equal(multiResult.toolResults[0]?.isError, false);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automations, Telegram, pulse exploration, and subagent tasks treat truncated turns as failures rather than success', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-trunc-consumers-'));
  let mode: 'text' | 'tool_call' | 'subagent_trunc' = 'text';
  const server = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (mode === 'subagent_trunc') {
      // Parent spawns a subagent; subagent gets length-truncated; parent waits and sees errored status.
      const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
      const lastUser = lastUserIdx >= 0 ? JSON.stringify(body.messages[lastUserIdx]!.content) : '';
      const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
      if (lastUser.includes('Message Type: FINAL_ANSWER')) {
        response.end(streamed('Observed child failure.'));
        return;
      }
      if (lastUser.includes('SUBAGENT_WORK_PROMPT')) {
        response.end(lengthText('Halfway subagent report...'));
        return;
      }
      if (toolMsgs.length === 0) {
        response.end(
          toolCalls({
            id: 'call_sub_1',
            name: 'spawn_agent',
            arguments: {
              task_name: 'trunc_child',
              message: 'SUBAGENT_WORK_PROMPT',
            },
          }),
        );
        return;
      }
      if (toolMsgs.length === 1) {
        JSON.parse(String(toolMsgs[0]!.content));
        response.end(
          toolCalls({
            id: 'call_wait_1',
            name: 'wait_agent',
            arguments: {},
          }),
        );
        return;
      }
      response.end(streamed('Observed child failure.'));
      return;
    }

    if (mode === 'tool_call') {
      response.end(
        lengthToolCall({
          id: 'call_consumer_cut',
          name: 'apply_patch',
          rawArguments: '{"patch":"*** Begin Patch\\n*** Add File: x.txt\\n+cut',
        }),
      );
      return;
    }
    response.end(lengthText('Partial consumer text.'));
  });

  let ctx!: ModuleContext;
  const probe = () =>
    defineModule(c => ({
      name: 'probe-trunc-consumers',
      start() {
        ctx = c;
      },
    }));

  const core = await openCore(root, { env: server.env(), extra: [probe()] });
  try {
    // 1. Automation run must fail on text truncation without leaking partial stdout/summary.
    mode = 'text';
    const autoText = await core.automations.create({
      name: 'Truncated Text Automation',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Produce full report',
      respectQuietHours: false,
    });
    const runText = await core.automations.runNow({ id: autoText.id });
    assert.equal(runText.status, 'failed');
    assert.equal(runText.error, 'agent_turn_truncated_text');
    assert.equal(runText.summary, null);
    assert.equal(runText.stdout, null);

    // 2. Automation run must fail on incomplete tool call truncation.
    mode = 'tool_call';
    const runTool = await core.automations.runNow({ id: autoText.id });
    assert.equal(runTool.status, 'failed');
    assert.equal(runTool.error, 'agent_turn_truncated_tool_call');

    // 3. Telegram reports truncation and preserves partial reply; never returns 'Done.' for truncated tool call.
    mode = 'text';
    const tgTextReply = await runConversationTurn({
      ctx,
      text: 'TG truncated text',
      activeConversationId: null,
      onConversationCreated: async () => {},
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: randomUUID(),
    });
    assert.ok(tgTextReply.includes('Partial consumer text.'), tgTextReply);
    assert.match(tgTextReply, /truncated at token limit/i);

    mode = 'tool_call';
    const tgToolReply = await runConversationTurn({
      ctx,
      text: 'TG truncated tool',
      activeConversationId: null,
      onConversationCreated: async () => {},
      replyTimeoutMs: 10_000,
      replyPollIntervalMs: 25,
      signal: new AbortController().signal,
      requestId: randomUUID(),
    });
    assert.notEqual(tgToolReply, 'Done.');
    assert.match(tgToolReply, /token limit.*tool call/i);

    // 4. Subagent task tool reports an error when child turn is length-truncated.
    mode = 'subagent_trunc';
    const rootId = await core.root();
    const taskReq = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: rootId,
        requestId: taskReq,
        message: 'Delegate to subagent.',
      }),
    );
    const taskSnap = await settled(core, rootId);
    const taskToolItem = taskSnap.items.find(
      item => item.requestId === taskReq && item.type === 'tool' && item.callId === 'call_wait_1',
    );
    assert.ok(taskToolItem && taskToolItem.type === 'tool');
    assert.match(taskToolItem.output, /"timed_out":false/);
    const childRec = ctx.use('task').listTasks(rootId)[0];
    assert.equal(childRec?.status, 'errored');
    assert.match(childRec?.error ?? '', /length_text/i);
    const reportItem = taskSnap.items.find(
      item => item.type === 'message' && item.source?.kind === 'backgroundTask',
    );
    assert.ok(reportItem && reportItem.type === 'message');
    assert.match(reportItem.text, /Status: errored/i);
    assert.match(reportItem.text, /length_text/i);

    // 5. Pulse exploration must not mark curiosity as answered when exploration turn is truncated.
    mode = 'text';
    const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const now = ctx.now();
      db.prepare(
        "INSERT INTO curiosities(id,question,origin_conversation,origin_request,intensity,status,exploration,created_at,updated_at) VALUES (?,?,?,?,?,'open',NULL,?,?)",
      ).run('cur-trunc', 'Why was the response truncated?', null, null, 0.9, now, now);
      db.prepare(
        "INSERT INTO jobs(id,kind,conversation_id,through_entry,phase,checkpoint,state,attempts,not_before,created_at,updated_at) VALUES (?,'explore',NULL,NULL,NULL,?,'pending',0,?,?,?)",
      ).run('job-trunc', JSON.stringify({ curiosity: 'cur-trunc', manual: true }), now, now, now);
      await ctx.use('pulse').drainDue();
      const job = db.prepare("SELECT state,attempts FROM jobs WHERE id='job-trunc'").get() as
        | { state: string; attempts: number }
        | undefined;
      assert.ok(job && job.attempts >= 1, 'exploration job must have attempted and failed');
      assert.notEqual(job.state, 'done', 'truncated exploration job must not finish as done');
      const curiosity = db.prepare("SELECT status,exploration FROM curiosities WHERE id='cur-trunc'").get() as
        | { status: string; exploration: string | null }
        | undefined;
      assert.equal(curiosity?.status, 'open', 'truncated exploration must not mark curiosity answered');
      assert.ok(curiosity?.exploration, 'exploration conversation should have been created');
      const expSnap = await core.conversations.snapshot({ conversationId: curiosity.exploration });
      assert.equal(expSnap.turns[0]?.status, 'failed');
    } finally {
      db.close();
    }
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
