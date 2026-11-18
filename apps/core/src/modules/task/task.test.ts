import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';

type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const toolsOf = (body: Body) => (body.tools ?? []).map(t => t.function.name);

test('explore and general subagents enforce metadata-driven tool roles, plan constraints, single-level isolation and clean search indexing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-roles-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'notes.md'), 'TARGET_FACT_42\n');

  const childToolSets: Record<string, string[]> = {};
  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    // Subagent: explore
    if (lastUser.includes('SUBAGENT_EXPLORE_PROMPT')) {
      childToolSets.explore = toolsOf(body);
      if (!toolMsgs.length) {
        response.end(toolCalls(
          { id: 'exp_read', name: 'read', arguments: { path: join(project, 'notes.md') } },
          { id: 'exp_search', name: 'memory_recall', arguments: { query: 'EARLIER_CHAT_TOKEN' } },
        ));
        return;
      }
      response.end(streamed(`Explore report: ${JSON.stringify(toolMsgs)}`));
      return;
    }

    // Subagent: general
    if (lastUser.includes('SUBAGENT_GENERAL_PROMPT')) {
      childToolSets.general = toolsOf(body);
      if (!toolMsgs.length) {
        response.end(toolCalls({ id: 'gen_write', name: 'write', arguments: { path: join(project, 'out.txt'), content: 'written-by-general\n' } }));
        return;
      }
      response.end(streamed('General finished writing out.txt.'));
      return;
    }

    // Parent conversation in Plan Mode: calls explore (allowed) and general (blocked by plan!)
    if (lastUser.includes('PLAN_TURN_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls(
          { id: 't_exp', name: 'task', arguments: { kind: 'explore', description: 'Find target fact', prompt: 'SUBAGENT_EXPLORE_PROMPT' } },
          { id: 't_gen_blocked', name: 'task', arguments: { kind: 'general', description: 'Try forbidden general', prompt: 'SUBAGENT_GENERAL_PROMPT' } },
        ));
        return;
      }
      response.end(toolCalls({
        id: 'p_ready',
        name: 'plan_ready',
        arguments: { plan: `Plan ready: ${JSON.stringify(toolMsgs)}`, steps: ['Apply fix'] },
      }));
      return;
    }

    // Parent conversation in Working Mode: runs general subagent
    if (lastUser.includes('WORK_TURN_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_gen_ok',
          name: 'task',
          arguments: { kind: 'general', description: 'Write output file', prompt: 'SUBAGENT_GENERAL_PROMPT' },
        }));
        return;
      }
      response.end(streamed('Parent received general report.'));
      return;
    }

    // Earlier conversation for session_search
    if (lastUser.includes('EARLIER_CHAT_TOKEN')) {
      response.end(streamed('Recorded earlier chat.'));
      return;
    }

    response.end(streamed('OK'));
  });

  let search!: (query: string) => Promise<{ sessions: unknown[] }>;
  const core = await openCore(root, { env: server.env(), extra: [defineModule(ctx => ({ name: 'fixture-session-search', start() { search = query => ctx.use('memory').search(query); } }))] });
  try {
    // 1. Seed an earlier conversation so session_search has an indexed hit, and also put PARENT_SECRET_WORD in parent.
    const earlierId = await core.root();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: earlierId,
      requestId: randomUUID(),
      message: 'EARLIER_CHAT_TOKEN is stored here.',
    }));
    await settled(core, earlierId);

    const parentId = randomUUID();
    await core.conversations.create({ conversationId: parentId, cwd: project });
    await core.plan.set({ conversationId: parentId, on: true });

    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: randomUUID(),
      message: 'PLAN_TURN_TEST with EARLIER_CHAT_TOKEN in parent',
    }));
    const planSnap = await settled(core, parentId);

    // Explore toolset strictly excludes mutating, process-control, owner-waiting and recursive tools!
    const exploreTools = childToolSets.explore ?? [];
    assert.ok(exploreTools.includes('read') && exploreTools.includes('grep') && exploreTools.includes('find'));
    for (const forbidden of ['write', 'edit', 'bash', 'process_start', 'process_kill', 'process_output', 'todo_write', 'plan_ready', 'ask_owner', 'task', 'tool_call', 'session_search', 'memory_remember', 'memory_revise']) {
      assert.equal(exploreTools.includes(forbidden), false, `explore must not receive ${forbidden}`);
    }

    // In Plan Mode, explore succeeded while general was blocked!
    const taskItems = planSnap.items.filter(i => i.type === 'tool' && i.name === 'task');
    assert.equal(taskItems.length, 2);
    const expItem = taskItems.find(i => i.type === 'tool' && i.callId === 't_exp');
    const genBlockedItem = taskItems.find(i => i.type === 'tool' && i.callId === 't_gen_blocked');
    assert.ok(expItem?.type === 'tool' && expItem.status === 'done' && expItem.output.includes('TARGET_FACT_42'));
    assert.ok(expItem?.type === 'tool' && !expItem.output.includes('PLAN_TURN_TEST'), 'subagent session_search excludes active parent conversation');
    assert.ok(genBlockedItem?.type === 'tool' && genBlockedItem.status === 'error');

    // 2. Turn Plan Mode off -> general subagent runs and writes out.txt, without `task` or `ask_owner` in its tools.
    await core.plan.set({ conversationId: parentId, on: false });
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parentId,
      requestId: randomUUID(),
      message: 'WORK_TURN_TEST',
    }));
    await settled(core, parentId);
    assert.equal(await readFile(join(project, 'out.txt'), 'utf8'), 'written-by-general\n');
    const generalTools = childToolSets.general ?? [];
    assert.ok(generalTools.includes('write') && generalTools.includes('bash'));
    assert.equal(generalTools.includes('task'), false, 'general cannot call task recursively');
    assert.equal(generalTools.includes('ask_owner'), false, 'general cannot call ask_owner');
    for(const name of ['session_search','memory_remember','memory_revise'])assert.equal(generalTools.includes(name),false);

    // 3. Subagent conversations never appear in `conversations.list` or pollute `session_search`!
    const listedIds = (await core.conversations.list({})).conversations.map(c => c.conversationId);
    assert.deepEqual(listedIds.sort(), [earlierId, parentId].sort());
    const sessionHits = (await search('SUBAGENT')).sessions;
    assert.equal(sessionHits.length, 0, 'child conversations are never indexed into session_search');
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancelling parent turn aborts subagent and stops only child-spawned processes while preserving parent dev server, and crash recovery resumes subagents idempotently', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-task-cancel-resume-'));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });

  let holdSubagentStream = false;
  let subagentCalls = 0;

  const server = await gateway(async (body: Body, response) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (lastUser.includes('START_PARENT_SERVER')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 'p_srv',
          name: 'process_start',
          arguments: { command: 'echo $$ > parent.pid; sleep 1000' },
        }));
      } else {
        response.end(streamed('Parent server running.'));
      }
      return;
    }

    if (lastUser.includes('CHILD_BG_AND_HANG')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 'c_srv',
          name: 'process_start',
          arguments: { command: 'echo $$ > child.pid; sleep 1000' },
        }));
        return;
      }
      // Hang after starting child process until parent cancels!
      response.write(`data: ${JSON.stringify({ id: 'h', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Child working…' }, finish_reason: null }] })}\n\n`);
      return;
    }

    if (lastUser.includes('PARENT_CANCEL_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_cancel',
          name: 'task',
          arguments: { kind: 'general', description: 'Child with process', prompt: 'CHILD_BG_AND_HANG' },
        }));
        return;
      }
      response.end(streamed('Unexpected finish'));
      return;
    }

    if (lastUser.includes('CHILD_RECOVERABLE_WORK')) {
      subagentCalls++;
      if (holdSubagentStream) {
        response.write(`data: ${JSON.stringify({ id: 'r', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: { role: 'assistant', content: 'Halfway' }, finish_reason: null }] })}\n\n`);
        return;
      }
      response.end(streamed('Recovered subagent answer!'));
      return;
    }

    if (lastUser.includes('PARENT_RECOVERY_TEST')) {
      if (!toolMsgs.length) {
        response.end(toolCalls({
          id: 't_recover',
          name: 'task',
          arguments: { kind: 'explore', description: 'Recoverable explore', prompt: 'CHILD_RECOVERABLE_WORK' },
        }));
        return;
      }
      response.end(streamed(`Final parent answer: ${JSON.stringify(toolMsgs)}`));
      return;
    }

    response.end(streamed('OK'));
  });

  let core = await openCore(root, { env: server.env() });
  let parentPid = 0;
  let childPid = 0;
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

    // 1. Start a long-lived dev server in the parent conversation.
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'START_PARENT_SERVER',
    }));
    await settled(core, convId);
    parentPid = Number((await readFile(join(project, 'parent.pid'), 'utf8')).trim());
    assert.ok(alive(parentPid));

    // 2. Run a subagent that spawns its own background process and hangs; cancel the parent turn!
    const cancelReqId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: cancelReqId,
      message: 'PARENT_CANCEL_TEST',
    }));
    await until(async () => {
      const p = await readFile(join(project, 'child.pid'), 'utf8').then(s => Number(s.trim()), () => 0);
      if (p > 0) childPid = p;
      return childPid > 0 && alive(childPid);
    }, 'child background process started');

    const cancelled = await core.conversations.cancel({ conversationId: convId, requestId: cancelReqId });
    assert.deepEqual(cancelled.outcome, { status: 'cancelled' });
    await until(() => !alive(childPid), 'cancelled subagent process group was cleaned up');
    assert.ok(alive(parentPid), 'parent pre-existing dev server stays alive across subagent cancellation!');

    // 3. Crash/restart recovery while a subagent is mid-flight reuses the same child conversation and completes!
    holdSubagentStream = true;
    const recoverConvId = randomUUID();
    await core.conversations.create({ conversationId: recoverConvId, cwd: project });
    await core.conversations.submit(SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: recoverConvId,
      requestId: randomUUID(),
      message: 'PARENT_RECOVERY_TEST',
    }));
    await until(() => subagentCalls >= 1, 'subagent started before restart');

    await core.close();
    holdSubagentStream = false;
    core = await openCore(root, { env: server.env() });
    const recoveredSnap = await settled(core, recoverConvId);
    assert.ok(recoveredSnap.items.some(i => i.type === 'message' && i.text.includes('Recovered subagent answer!')));
    const recoveredTaskCalls = recoveredSnap.items.filter(i => i.type === 'tool' && i.name === 'task');
    assert.equal(recoveredTaskCalls.length, 1, 'reused the single child task call without duplicating');
  } finally {
    await core.close().catch(() => {});
    if (parentPid) try { process.kill(-parentPid, 'SIGKILL'); } catch {}
    if (childPid) try { process.kill(-childPid, 'SIGKILL'); } catch {}
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
