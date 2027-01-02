import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema, type AgentStatus } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';

type Body = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};

function lastUserText(body: Body): string {
  const found = [...body.messages].reverse().find(m => m.role === 'user');
  if (!found) return '';
  return typeof found.content === 'string' ? found.content : JSON.stringify(found.content);
}

function toolMsgsSinceLastUser(body: Body): { content: string }[] {
  const idx = body.messages.map(m => m.role).lastIndexOf('user');
  return body.messages
    .slice(idx + 1)
    .filter(m => m.role === 'tool')
    .map(m => ({ content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }));
}

test('send_message is QueueOnly (never wakes idle agent), delivers queued note on next followup_task, and rejects /root in followup_task/interrupt_agent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-queueonly-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let childCalls = 0;
  let childTurn2Payload = '';
  let followupRootErr = '';
  let interruptRootErr = '';
  let interruptPrevStatus = '';
  let interruptEntered = false;
  let parentFinalAcks = 0;

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      parentFinalAcks++;
      response.end(streamed('Parent acked final answer.'));
      return;
    }

    if (prompt.includes('CHILD_INITIAL_QUICK')) {
      childCalls++;
      response.end(streamed('QUICK_DONE_1'));
      return;
    }
    if (prompt.includes('CHILD_NEXT_TASK')) {
      childCalls++;
      childTurn2Payload = prompt;
      response.end(streamed('TURN_2_DONE'));
      return;
    }
    if (prompt.includes('CHILD_HANG_INTERRUPT')) {
      interruptEntered = true;
      response.write(chunk({ role: 'assistant', content: 'still working...' }, null));
      return;
    }
    if (prompt.includes('CHILD_AFTER_INTERRUPT')) {
      response.end(streamed('REUSED_AFTER_INTERRUPT_OK'));
      return;
    }

    if (prompt.includes('STEP_1_SPAWN_AND_GUARD')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-1', name: 'spawn_agent', arguments: { task_name: 'helper', message: 'CHILD_INITIAL_QUICK' } },
            { id: 'ft-root', name: 'followup_task', arguments: { target: '/root', message: 'Not allowed' } },
            { id: 'int-root', name: 'interrupt_agent', arguments: { target: '/root' } },
          ),
        );
        return;
      }
      followupRootErr = tools[1]!.content;
      interruptRootErr = tools[2]!.content;
      response.end(streamed('Step 1 done.'));
      return;
    }

    if (prompt.includes('STEP_2_SEND_TO_IDLE')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sm-idle',
            name: 'send_message',
            arguments: { target: 'helper', message: 'QUEUED_HINT_FOR_IDLE_HELPER' },
          }),
        );
        return;
      }
      response.end(streamed('Sent message to idle helper.'));
      return;
    }

    if (prompt.includes('STEP_3_FOLLOWUP_IDLE')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-2',
            name: 'followup_task',
            arguments: { target: '/root/helper', message: 'CHILD_NEXT_TASK' },
          }),
        );
        return;
      }
      response.end(streamed('Sent followup task.'));
      return;
    }

    if (prompt.includes('STEP_4_INTERRUPT_AND_REUSE')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-int',
            name: 'spawn_agent',
            arguments: { task_name: 'interruptible', message: 'CHILD_HANG_INTERRUPT' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        await until(() => interruptEntered, 'interruptible child did not enter');
        response.end(toolCalls({ id: 'int-1', name: 'interrupt_agent', arguments: { target: 'interruptible' } }));
        return;
      }
      if (tools.length === 2) {
        interruptPrevStatus = tools[1]!.content;
        response.end(streamed('Interrupted cleanly.'));
        return;
      }
      response.end(streamed('Done.'));
      return;
    }

    if (prompt.includes('STEP_5_REUSE_INTERRUPTED')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'ft-re',
            name: 'followup_task',
            arguments: { target: 'interruptible', message: 'CHILD_AFTER_INTERRUPT' },
          }),
        );
        return;
      }
      response.end(streamed('Reused interrupted agent.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-queueonly' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();

  // Step 1: spawn helper and wait for it to finish & become idle.
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'STEP_1_SPAWN_AND_GUARD' }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId).find(r => r.taskName === 'helper');
    return Boolean(rec && rec.reportedAt !== null);
  });
  await settled(core, convId);
  assert.match(followupRootErr, /root/i);
  assert.match(interruptRootErr, /root/i);
  assert.equal(childCalls, 1);

  // Step 2: send_message to idle helper MUST stay queued and NEVER wake the idle child!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'STEP_2_SEND_TO_IDLE' }),
  );
  await settled(core, convId);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(childCalls, 1, 'send_message must NEVER wake an idle agent');
  assert.equal(ctx.use('task').listTasks(convId).find(r => r.taskName === 'helper')?.status, 'completed');

  // Step 3: followup_task wakes idle helper and bundles the queued MESSAGE ahead of NEW_TASK!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'STEP_3_FOLLOWUP_IDLE' }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId).find(r => r.taskName === 'helper');
    return Boolean(rec && rec.turnCount === 2 && rec.status === 'completed' && rec.reportedAt !== null);
  });
  await settled(core, convId);
  assert.equal(childCalls, 2);
  assert.ok(childTurn2Payload.includes('QUEUED_HINT_FOR_IDLE_HELPER'), 'queued send_message must arrive on next turn');
  assert.ok(childTurn2Payload.includes('CHILD_NEXT_TASK'));

  // Step 4: interrupt_agent aborts active turn WITHOUT emitting FINAL_ANSWER!
  const acksBeforeInterrupt = parentFinalAcks;
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'STEP_4_INTERRUPT_AND_REUSE' }),
  );
  await settled(core, convId);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(parentFinalAcks, acksBeforeInterrupt, 'interrupt_agent must NOT emit FINAL_ANSWER');
  const parsedPrev = JSON.parse(interruptPrevStatus) as { previous_status: AgentStatus };
  assert.equal(parsedPrev.previous_status.status, 'running');
  const intRow = ctx.use('task').listTasks(convId).find(r => r.taskName === 'interruptible')!;
  assert.equal(intRow.status, 'interrupted');

  // Step 5: interrupted child remains reusable via followup_task!
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'STEP_5_REUSE_INTERRUPTED' }),
  );
  await until(() => {
    const rec = ctx.use('task').listTasks(convId).find(r => r.taskName === 'interruptible');
    return Boolean(rec && rec.status === 'completed' && rec.lastAgentMessage === 'REUSED_AFTER_INTERRUPT_OK');
  });
  await settled(core, convId);
});

test('idle parent waking coalesces near-simultaneous FINAL_ANSWERs into one wake-up and never wakes on plain send_message', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-coalesce-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseAll!: () => void;
  const finishGate = new Promise<void>(resolve => {
    releaseAll = resolve;
  });
  let msgOnlySent = false;
  let releaseMsgOnly!: () => void;
  const msgOnlyGate = new Promise<void>(resolve => {
    releaseMsgOnly = resolve;
  });
  const entered = new Set<string>();
  const wakePrompts: string[] = [];

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      wakePrompts.push(prompt);
      response.end(streamed('Parent synthesized coalesced reports.'));
      return;
    }

    if (prompt.includes('MSG_ONLY_CHILD')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sm-parent',
            name: 'send_message',
            arguments: { target: '/root', message: 'PLAIN_PROGRESS_NOTE_NO_WAKE' },
          }),
        );
        return;
      }
      msgOnlySent = true;
      await msgOnlyGate;
      response.end(streamed('MSG_ONLY_FINAL'));
      return;
    }

    for (const tag of ['COALESCE_A', 'COALESCE_B']) {
      if (prompt.includes(tag)) {
        entered.add(tag);
        await finishGate;
        response.end(streamed(`RESULT_${tag}`));
        return;
      }
    }

    if (prompt.includes('START_COALESCE_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-a', name: 'spawn_agent', arguments: { task_name: 'worker_a', message: 'COALESCE_A' } },
            { id: 'sp-b', name: 'spawn_agent', arguments: { task_name: 'worker_b', message: 'COALESCE_B' } },
            { id: 'sp-m', name: 'spawn_agent', arguments: { task_name: 'messenger', message: 'MSG_ONLY_CHILD' } },
          ),
        );
        return;
      }
      response.end(streamed('Parent going idle.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    taskOptions: { coalesceMs: 120 },
    extra: [defineModule(c => { ctx = c; return { name: 'cap-coalesce' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'START_COALESCE_TEST' }),
  );
  await settled(core, convId);
  await until(() => entered.size === 2 && msgOnlySent, 'children did not reach gates');

  // Plain send_message to /root while parent is idle MUST NOT wake the idle parent!
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(wakePrompts.length, 0, 'plain send_message must NOT wake an idle parent');

  // Release both worker_a and worker_b simultaneously -> their FINAL_ANSWERs + queued MESSAGE coalesce into ONE wake-up!
  releaseAll();
  await until(() => wakePrompts.length === 1, 'coalesced parent wake-up did not fire');
  await settled(core, convId);
  await new Promise(resolve => setTimeout(resolve, 200));

  assert.equal(wakePrompts.length, 1, 'near-simultaneous completions must coalesce into a single parent wake-up');
  assert.ok(wakePrompts[0]!.includes('RESULT_COALESCE_A'));
  assert.ok(wakePrompts[0]!.includes('RESULT_COALESCE_B'));
  assert.ok(wakePrompts[0]!.includes('PLAIN_PROGRESS_NOTE_NO_WAKE'));

  // Release the 3rd child so core closes cleanly.
  releaseMsgOnly();
  await until(() => ctx.use('task').listTasks(convId).every(r => r.status === 'completed'));
  await settled(core, convId);
});

test('shared-workspace subagent edits record completion evidence and invalidate prior parent verifications', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-shared-ev-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'app.ts'), 'export const v = 1;\n');
  await writeFile(join(projectDir, 'check.mjs'), 'process.exit(0);\n');

  let phase = 0;
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('CHILD_EDIT_APP')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'c-write',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: app.ts\n@@\n-export const v = 1;\n+export const v = 2;\n*** End Patch',
            },
          }),
        );
        return;
      }
      response.end(streamed('Edited app.ts to v=2.'));
      return;
    }

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      // Parent claims done WITHOUT re-running node check.mjs after subagent edited app.ts!
      response.end(streamed('Fixed app.ts and verified with node check.mjs.'));
      return;
    }

    if (prompt.includes('Fix app.ts and run node check.mjs')) {
      if (phase === 0) {
        phase = 1;
        // Parent runs check FIRST, BEFORE subagent edits app.ts!
        response.end(toolCalls({ id: 'p-check', name: 'bash', arguments: { command: 'node check.mjs' } }));
        return;
      }
      if (phase === 1) {
        phase = 2;
        response.end(
          toolCalls({
            id: 'p-spawn',
            name: 'spawn_agent',
            arguments: { task_name: 'editor', message: 'CHILD_EDIT_APP' },
          }),
        );
        return;
      }
      if (phase === 2) {
        phase = 3;
        response.end(toolCalls({ id: 'p-wait', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Still claiming done without re-running check.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-shared-ev' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectDir });

  const reqId = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: reqId,
      message: 'Fix app.ts and run node check.mjs to verify.',
    }),
  );
  const snap = await settled(core, convId);

  const evidence = await ctx.use('conversations').completionEvidence(convId, reqId);
  assert.ok(evidence, 'completion evidence must exist');
  assert.ok(
    evidence.filesEdited.some(e => e.viaSubagent && e.path.endsWith('app.ts')),
    'shared-workspace subagent edit must be recorded in completion evidence',
  );
  assert.ok(
    evidence.gaps.includes('stale_verification'),
    `shared-workspace edit after earlier verification must trigger stale_verification (got gaps: ${JSON.stringify(evidence.gaps)})`,
  );
  assert.equal(evidence.continuationCount, 0);
  assert.equal(snap.turns[0]?.status, 'answered');
});
