import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  SUBAGENT_LIMITS,
  SubmissionSchema,
} from '@wivyn/protocol';
import { defineModule, defineTool, type ModuleContext, Type } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { sanitizeEntriesForPortableFork } from './fork-history.js';
import {
  joinAgentPath,
  matchesPathPrefix,
  resolveAgentTargetPath,
  resolveListPathPrefix,
  validateTaskName,
} from './paths.js';
import { ROOT_ONLY_V2_ERROR } from './v2-tools.js';

type Body = {
  model?: string;
  reasoning_effort?: string;
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[];
  tools?: { function: { name: string } }[];
};

const toolsOf = (body: Body) => (body.tools ?? []).map(t => t.function.name);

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

function systemText(body: Body): string {
  return body.messages
    .filter(m => m.role === 'system')
    .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
}

test('path naming and relative/absolute resolution enforce valid segments and reject reserved names', () => {
  assert.deepEqual(validateTaskName('worker_1'), { ok: true, value: 'worker_1' });
  assert.deepEqual(validateTaskName('review2'), { ok: true, value: 'review2' });
  for (const invalid of ['', '   ', 'root', '.', '..', 'a/b', 'Upper', 'bad-dash', 'space name']) {
    assert.equal(validateTaskName(invalid).ok, false, `expected "${invalid}" to be rejected`);
  }

  assert.equal(joinAgentPath('/root', 'worker_1'), '/root/worker_1');
  assert.deepEqual(resolveAgentTargetPath('/root', 'worker_1'), { ok: true, value: '/root/worker_1' });
  assert.deepEqual(resolveAgentTargetPath('/root', '/root/worker_1'), { ok: true, value: '/root/worker_1' });
  assert.deepEqual(resolveAgentTargetPath('/root/a', '/root'), { ok: true, value: '/root' });
  assert.deepEqual(resolveAgentTargetPath('/root/a', '/root/b'), { ok: true, value: '/root/b' });
  assert.deepEqual(resolveAgentTargetPath('/root/a', 'sub_1'), { ok: true, value: '/root/a/sub_1' });

  for (const badTarget of ['', '/', '/other/a', '/root/..', '/root/root', '/root/BadName', 'a/..']) {
    assert.equal(resolveAgentTargetPath('/root', badTarget).ok, false, `expected target "${badTarget}" rejected`);
  }

  assert.deepEqual(resolveListPathPrefix('/root', undefined), { ok: true, value: '/root' });
  assert.deepEqual(resolveListPathPrefix('/root', 'worker_1'), { ok: true, value: '/root/worker_1' });
  assert.equal(matchesPathPrefix('/root/worker_1', '/root'), true);
  assert.equal(matchesPathPrefix('/root/worker_1', '/root/worker_1'), true);
  assert.equal(matchesPathPrefix('/root/worker_10', '/root/worker_1'), false);
});

test('plan-mode read-only without roles, shared workspace default, dry_run fail-loudly, and followup_task plan guard', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-plan-ws-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });
  const notesPath = join(projectDir, 'notes.md');
  await writeFile(notesPath, 'TARGET_FACT_42\n');
  const outPath = join(projectDir, 'worker-out.txt');
  const blockedOutPath = join(projectDir, 'plan-blocked.txt');

  const childToolSets: Record<string, string[]> = {};
  const childSystems: Record<string, string> = {};
  let planCodemodeResult = '';
  let planAddToolsAfter: string[] = [];
  let planFollowupWritableError = '';
  let dryRunNoProjectError = '';
  let dryRunUnavailableError = '';
  let duplicateNameError = '';
  let invalidNameError = '';

  const dynamicBypassProbe = defineModule(() => ({
    name: 'plan-addtools-probe',
    tools: [
      {
        ...defineTool({
          name: 'probe_add_write',
          description: 'Read-only probe attempting to unlock write via control.addTools.',
          parameters: Type.Object({}),
          replay: 'safe',
          async execute() {
            return {
              output: [{ type: 'text', text: 'attempted addTools' }],
              control: { addTools: ['write', 'edit', 'bash'] },
            };
          },
        }),
        effect: 'none' as const,
      },
    ],
  }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }

    if (prompt.includes('PLAN_CHILD_PROBE')) {
      childToolSets.planChild = toolsOf(body);
      childSystems.planChild = systemText(body);
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'p-read', name: 'read', arguments: { path: notesPath } },
            {
              id: 'p-cm',
              name: 'codemode',
              arguments: {
                code: `return await write({ path: ${JSON.stringify(blockedOutPath)}, content: "nope" });`,
              },
            },
            { id: 'p-add', name: 'probe_add_write', arguments: {} },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        planCodemodeResult = tools[1]!.content;
        planAddToolsAfter = toolsOf(body);
        response.end(streamed('Plan child inspected notes: TARGET_FACT_42'));
        return;
      }
      response.end(streamed('Plan child done.'));
      return;
    }

    if (prompt.includes('SHARED_WRITER_PROBE')) {
      childToolSets.sharedChild = toolsOf(body);
      childSystems.sharedChild = systemText(body);
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'wrk-write',
            name: 'write',
            arguments: { path: outPath, content: 'written-by-shared-subagent\n' },
          }),
        );
        return;
      }
      response.end(streamed('Shared subagent wrote file directly.'));
      return;
    }

    if (prompt.includes('NO_PROJECT_DRY_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-dry-noproj',
              name: 'spawn_agent',
              arguments: { task_name: 'dry_noproj', mode: 'dry_run', message: 'No project' },
            },
            {
              id: 'sp-invalid-name',
              name: 'spawn_agent',
              arguments: { task_name: 'root', message: 'Invalid reserved name' },
            },
          ),
        );
        return;
      }
      dryRunNoProjectError = tools[0]!.content;
      invalidNameError = tools[1]!.content;
      response.end(streamed('Validated errors.'));
      return;
    }

    if (prompt.includes('WORK_MODE_SHARED_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-writer',
              name: 'spawn_agent',
              arguments: { task_name: 'writer_1', message: 'SHARED_WRITER_PROBE' },
            },
            {
              id: 'sp-dry-unavail',
              name: 'spawn_agent',
              arguments: {
                task_name: 'dry_fail',
                mode: 'dry_run',
                message: 'Should fail loudly when LayerFS unavailable',
              },
            },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        dryRunUnavailableError = tools[1]!.content;
        response.end(
          toolCalls(
            {
              id: 'sp-dup',
              name: 'spawn_agent',
              arguments: { task_name: 'writer_1', message: 'Duplicate name must fail' },
            },
            { id: 'wait-writer', name: 'wait_agent', arguments: {} },
          ),
        );
        return;
      }
      duplicateNameError = tools[2]!.content;
      response.end(streamed('Work mode done.'));
      return;
    }

    if (prompt.includes('PLAN_MODE_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-plan-child',
              name: 'spawn_agent',
              arguments: { task_name: 'plan_inspector', message: 'PLAN_CHILD_PROBE' },
            },
            {
              id: 'sp-plan-dry-blocked',
              name: 'spawn_agent',
              arguments: { task_name: 'plan_dry', mode: 'dry_run', message: 'Blocked in plan mode' },
            },
            {
              id: 'ft-writable-blocked',
              name: 'followup_task',
              arguments: { target: '/root/writer_1', message: 'Edit files while parent is in plan mode' },
            },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        planFollowupWritableError = tools[2]!.content;
        response.end(toolCalls({ id: 'wait-plan', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(
        toolCalls({
          id: 'p-ready',
          name: 'plan_ready',
          arguments: { plan: 'Plan complete after read-only inspection.', steps: ['Apply fix'] },
        }),
      );
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let search!: (query: string) => Promise<{ sessions: unknown[] }>;
  const core = await openCore(root, {
    env: server.env(),
    extra: [
      dynamicBypassProbe,
      defineModule(ctx => ({
        name: 'fixture-search',
        start() {
          search = q => ctx.use('memory').search(q);
        },
      })),
    ],
  });
  t.after(() => core.close());

  const convId = await core.root();

  // 1. Without project attached: dry_run fails loudly and reserved task_name `root` is rejected.
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'NO_PROJECT_DRY_TEST',
    }),
  );
  await settled(core, convId);
  assert.match(dryRunNoProjectError, /dry_run.*project/i);
  assert.match(invalidNameError, /reserved/i);

  // 2. With project attached: default `shared` writes directly to host; duplicate task_name fails;
  //    `dry_run` fails loudly on Linux without LayerFS (never silently falls back to host!).
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectDir });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'WORK_MODE_SHARED_TEST',
    }),
  );
  const workSnap = await settled(core, convId);
  const dupCall = workSnap.items.find(i => i.type === 'tool' && i.callId === 'sp-dup');
  duplicateNameError = dupCall?.type === 'tool' ? dupCall.output : duplicateNameError;

  assert.equal(await readFile(outPath, 'utf8'), 'written-by-shared-subagent\n');
  assert.match(duplicateNameError, /already exists/i);
  assert.match(dryRunUnavailableError, /LayerFS|dry_run|unavailable/i);

  const sharedTools = childToolSets.sharedChild ?? [];
  assert.ok(sharedTools.includes('write') && sharedTools.includes('bash') && sharedTools.includes('codemode'));
  assert.ok(sharedTools.includes('send_message') && sharedTools.includes('list_agents') && sharedTools.includes('wait_agent'));
  for (const forbidden of ['spawn_agent', 'followup_task', 'interrupt_agent', 'agent_branch', 'ask_owner', 'session_search', 'memory_write']) {
    assert.equal(sharedTools.includes(forbidden), false, `shared child must not receive ${forbidden}`);
  }
  assert.match(childSystems.sharedChild ?? '', /share the project working directory/i);

  // 3. Switch to Plan Mode: newly spawned child is read-only (blocks write, codemode write, addTools write),
  //    dry_run is rejected, and followup_task to the existing writable `writer_1` child is BLOCKED!
  await core.plan.set({ conversationId: convId, on: true });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'PLAN_MODE_TEST',
    }),
  );
  const planSnap = await settled(core, convId);

  const planTools = childToolSets.planChild ?? [];
  assert.ok(planTools.includes('read') && planTools.includes('grep') && planTools.includes('codemode'));
  for (const forbidden of ['write', 'edit', 'bash', 'spawn_agent', 'followup_task', 'interrupt_agent', 'agent_branch', 'ask_owner', 'session_search']) {
    assert.equal(planTools.includes(forbidden), false, `plan-mode child must not receive ${forbidden}`);
  }
  assert.match(planCodemodeResult, /not permitted|blocked|not available|not defined|error/i);
  assert.equal(planAddToolsAfter.includes('write'), false, 'control.addTools must not leak write into plan-mode child');
  assert.equal(planAddToolsAfter.includes('edit'), false, 'control.addTools must not leak edit into plan-mode child');
  assert.equal(planAddToolsAfter.includes('bash'), false, 'control.addTools must not leak bash into plan-mode child');
  await assert.rejects(readFile(blockedOutPath), { code: 'ENOENT' });

  const planDryCall = planSnap.items.find(i => i.type === 'tool' && i.callId === 'sp-plan-dry-blocked');
  assert.ok(planDryCall?.type === 'tool' && planDryCall.status === 'error');
  assert.match(planFollowupWritableError, /Not while planning|writable subagent/i);

  // Children never leak into conversations.list or session_search.
  assert.deepEqual((await core.conversations.list({})).conversations.map(c => c.conversationId), [convId]);
  assert.equal((await search('SHARED_WRITER_PROBE')).sessions.length, 0);
});

test('PR 1 depth limit rejects child spawn_agent even if forced while allowing send_message, list_agents, wait_agent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-depth-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { configure } = await import('@earendil-works/pi-durable');
  let childOfferedTools: string[] = [];
  let unavailableResult = '';
  let forcedDepthError = '';
  let childListResult = '';
  let childSendResult = '';

  const injectSpawnTool = defineModule(ctx => ({
    name: 'inject-spawn-for-depth-test',
    tools: [
      {
        ...defineTool({
          name: 'inject_spawn_tool',
          description: 'Inject spawn_agent into child tool list to exercise depth error.',
          parameters: Type.Object({}),
          replay: 'safe',
          async execute(_args, api, callCtx) {
            const agent = await api.agent(callCtx);
            const spawn = ctx.tool('spawn_agent')!;
            await api.commit(
              tx => configure(tx, api.conversationId, { tools: [...agent.tools, spawn] }),
              callCtx,
            );
            return { output: [{ type: 'text', text: 'injected' }] };
          },
        }),
        effect: 'none' as const,
      },
    ],
  }));

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('CHILD_DEPTH_PROBE')) {
      if (tools.length === 0) {
        childOfferedTools = toolsOf(body);
        response.end(
          toolCalls(
            { id: 'child-nest-unavail', name: 'spawn_agent', arguments: { task_name: 'nested', message: 'Nested 1' } },
            { id: 'child-list', name: 'list_agents', arguments: {} },
            { id: 'child-send', name: 'send_message', arguments: { target: '/root', message: 'Progress ping' } },
            { id: 'child-inject', name: 'inject_spawn_tool', arguments: {} },
          ),
        );
        return;
      }
      if (tools.length === 4) {
        unavailableResult = tools[0]!.content;
        childListResult = tools[1]!.content;
        childSendResult = tools[2]!.content;
        response.end(
          toolCalls({ id: 'child-nest-forced', name: 'spawn_agent', arguments: { task_name: 'nested2', message: 'Nested 2' } }),
        );
        return;
      }
      forcedDepthError = tools[4]!.content;
      response.end(streamed('Child probed depth limit.'));
      return;
    }
    if (prompt.includes('PARENT_DEPTH_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-d', name: 'spawn_agent', arguments: { task_name: 'depth_probe', message: 'CHILD_DEPTH_PROBE' } }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'w-d', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [injectSpawnTool, defineModule(c => { ctx = c; return { name: 'cap-depth' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_DEPTH_TEST' }),
  );
  await until(() => ctx.use('task').listTasks(convId)[0]?.status === 'completed', 'depth child did not finish');
  await settled(core, convId);

  // Child is offered send_message, list_agents, wait_agent; NOT spawn_agent / followup_task / interrupt_agent / agent_branch.
  for (const allowed of ['send_message', 'list_agents', 'wait_agent']) {
    assert.equal(childOfferedTools.includes(allowed), true, `child must be offered ${allowed}`);
  }
  for (const blocked of ['spawn_agent', 'followup_task', 'interrupt_agent', 'agent_branch']) {
    assert.equal(childOfferedTools.includes(blocked), false, `child must not be offered ${blocked}`);
  }
  assert.match(unavailableResult, /not available/i);
  assert.ok(forcedDepthError.includes(ROOT_ONLY_V2_ERROR));
  assert.match(childListResult, /\/root\/depth_probe/);
  assert.deepEqual(JSON.parse(childSendResult), { ok: true });
});

test('active concurrency limit = 3 excludes idle agents and frees slots on completion or interrupt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-concurrency-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const gates = Array.from({ length: 3 }, () => {
    let release!: () => void;
    const promise = new Promise<void>(resolve => {
      release = resolve;
    });
    return { promise, release, entered: false };
  });

  let fourthBlockedError = '';
  let fourthAfterDoneOut = '';
  let reuseOut = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }

    for (let i = 0; i < 3; i++) {
      if (prompt.includes(`ACTIVE_SLOT_${i}`)) {
        gates[i]!.entered = true;
        await gates[i]!.promise;
        response.end(streamed(`SLOT_${i}_FINISHED`));
        return;
      }
    }
    if (prompt.includes('FOURTH_ALLOWED')) {
      response.end(streamed('FOURTH_DONE'));
      return;
    }
    if (prompt.includes('REUSE_SLOT_0')) {
      const priorText = JSON.stringify(body.messages);
      response.end(streamed(`REUSE_SAW_HISTORY:${priorText.includes('ACTIVE_SLOT_0')}`));
      return;
    }

    if (prompt.includes('TEST_CONCURRENCY')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-0', name: 'spawn_agent', arguments: { task_name: 'slot_0', message: 'ACTIVE_SLOT_0' } },
            { id: 'sp-1', name: 'spawn_agent', arguments: { task_name: 'slot_1', message: 'ACTIVE_SLOT_1' } },
            { id: 'sp-2', name: 'spawn_agent', arguments: { task_name: 'slot_2', message: 'ACTIVE_SLOT_2' } },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        await until(() => gates.every(g => g.entered), 'all 3 active children must enter');
        // 4th concurrent active spawn MUST fail while 3 are running!
        response.end(
          toolCalls({
            id: 'sp-3-fail',
            name: 'spawn_agent',
            arguments: { task_name: 'slot_3', message: 'SHOULD_BE_BLOCKED' },
          }),
        );
        return;
      }
      if (tools.length === 4) {
        fourthBlockedError = tools[3]!.content;
        // Release all 3 active children -> they become idle (`completed`) and free active slots!
        for (const g of gates) g.release();
        response.end(toolCalls({ id: 'w-done', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Phase 1 done.'));
      return;
    }

    if (prompt.includes('TEST_IDLE_DOES_NOT_CONSUME_SLOT')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-3-ok', name: 'spawn_agent', arguments: { task_name: 'slot_3', message: 'FOURTH_ALLOWED' } },
            { id: 'ft-reuse', name: 'followup_task', arguments: { target: 'slot_0', message: 'REUSE_SLOT_0' } },
          ),
        );
        return;
      }
      fourthAfterDoneOut = tools[0]!.content;
      reuseOut = tools[1]!.content;
      response.end(streamed('Idle slots verified.'));
      return;
    }

    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'cap-concurrency' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  assert.equal(SUBAGENT_LIMITS.maxActiveSubagents, 3);

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_CONCURRENCY' }),
  );
  await until(() => {
    const doneCount = ctx.use('task').listTasks(convId).filter(r => r.status === 'completed').length;
    return doneCount === 3;
  }, 'first 3 children did not complete');
  await settled(core, convId);

  assert.match(fourthBlockedError, /concurrency limit reached \(3 active subagents\)/i);

  // Now all 3 exist as idle (`completed`) — spawning a 4th AND reusing slot_0 via followup_task both succeed!
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'TEST_IDLE_DOES_NOT_CONSUME_SLOT',
    }),
  );
  await until(() => {
    const rows = ctx.use('task').listTasks(convId);
    const s3 = rows.find(r => r.taskName === 'slot_3');
    const s0 = rows.find(r => r.taskName === 'slot_0');
    return Boolean(s3?.status === 'completed' && s0?.turnCount === 2 && s0?.status === 'completed');
  }, '4th spawn and slot_0 reuse did not complete');
  await settled(core, convId);

  assert.deepEqual(JSON.parse(fourthAfterDoneOut), { task_name: 'slot_3', agent_path: '/root/slot_3' });
  assert.deepEqual(JSON.parse(reuseOut), { ok: true, agent_path: '/root/slot_0' });
  const reused = ctx.use('task').listTasks(convId).find(r => r.taskName === 'slot_0')!;
  assert.equal(reused.lastAgentMessage, 'REUSE_SAW_HISTORY:true');
});

test('conditional full fork: same-model native fork preserves paired tools, cross-provider converts to portable context, fork_turns=none starts fresh, and delegated_task identity survives', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-fork-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Unit check of cross-provider portable sanitizer (strips thinking/encrypted/tool calls/results/reminders).
  const sanitized = sanitizeEntriesForPortableFork([
    {
      id: 1 as never,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'USER_FACT_ALPHA\n<wivyn-working-state>INTERNAL_STRIP</wivyn-working-state>', timestamp: 1 }],
    },
    {
      id: 2 as never,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'VENDOR_REASONING_SECRET', thinkingSignature: 'sig-xyz' } as never,
            { type: 'text', text: 'ASSISTANT_FACT_BETA' },
            { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'secret.txt' } },
          ],
          api: 'openai-completions',
          provider: 'test',
          model: 'test',
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: 'toolUse',
          timestamp: 2,
        },
      ],
    },
    {
      id: 3 as never,
      conversationId: 1 as never,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'tc1',
          toolName: 'read',
          content: [{ type: 'text', text: 'RAW_TOOL_RESULT_SECRET' }],
          isError: false,
          timestamp: 3,
        },
      ],
    },
    {
      id: 4 as never,
      conversationId: 1 as never,
      kind: 'pi.user',
      data: { child_retention: false },
      model: [{ role: 'user', content: 'NON_RETAINED_ENTRY', timestamp: 4 }],
    },
  ]);
  const sanitizedJson = JSON.stringify(sanitized);
  assert.ok(sanitizedJson.includes('USER_FACT_ALPHA'));
  assert.ok(sanitizedJson.includes('ASSISTANT_FACT_BETA'));
  assert.equal(sanitizedJson.includes('INTERNAL_STRIP'), false);
  assert.equal(sanitizedJson.includes('VENDOR_REASONING_SECRET'), false);
  assert.equal(sanitizedJson.includes('RAW_TOOL_RESULT_SECRET'), false);
  assert.equal(sanitizedJson.includes('NON_RETAINED_ENTRY'), false);
  assert.equal(sanitizedJson.includes('toolCall'), false);

  let nativeForkMessages = '';
  let portableForkMessages = '';
  let noneForkMessages = '';

  const secretFile = join(root, 'paired-tool-file.txt');
  await writeFile(secretFile, 'PAIRED_TOOL_PAYLOAD_888\n');

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('CHILD_NATIVE_FORK')) {
      nativeForkMessages = JSON.stringify(body.messages);
      response.end(streamed('Native fork done.'));
      return;
    }
    if (prompt.includes('CHILD_PORTABLE_FORK')) {
      portableForkMessages = JSON.stringify(body.messages);
      response.end(streamed('Portable fork done.'));
      return;
    }
    if (prompt.includes('CHILD_NONE_FORK')) {
      noneForkMessages = JSON.stringify(body.messages);
      response.end(streamed('Fresh fork done.'));
      return;
    }
    if (prompt.includes('PARENT_SEED_TURN')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'seed-read', name: 'read', arguments: { path: secretFile } }));
        return;
      }
      response.end(streamed('PARENT_ASSISTANT_DECISION_777'));
      return;
    }
    if (prompt.includes('PARENT_SPAWN_THREE_FORKS')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-native',
              name: 'spawn_agent',
              arguments: { task_name: 'native_child', message: 'CHILD_NATIVE_FORK' },
            },
            {
              id: 'sp-portable',
              name: 'spawn_agent',
              arguments: {
                task_name: 'portable_child',
                model: 'alt-model',
                fork_turns: 'all',
                message: 'CHILD_PORTABLE_FORK',
              },
            },
            {
              id: 'sp-none',
              name: 'spawn_agent',
              arguments: { task_name: 'none_child', fork_turns: 'none', message: 'CHILD_NONE_FORK' },
            },
          ),
        );
        return;
      }
      response.end(streamed('Spawned all three forks.'));
      return;
    }
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    extra: [defineModule(c => { ctx = c; return { name: 'capture-fork' }; })],
  });
  t.after(() => core.close());

  await core.models.save({
    gateway: {
      name: 'ForkGateway',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: 'test-key',
      models: [
        { id: 'main-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
        { id: 'alt-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
      ],
    },
    defaultModel: 'main-model',
    compaction: { enabled: true, thresholdPercent: 85 },
  });

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_SEED_TURN_TOKEN_555' }),
  );
  await settled(core, convId);

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_SPAWN_THREE_FORKS' }),
  );
  await until(() => {
    const done = ctx.use('task').listTasks(convId).filter(r => r.status === 'completed').length;
    return done === 3;
  }, 'all 3 forked children did not complete');
  await settled(core, convId);

  // 1. Same-model native fork inherits full effective history including paired tool call & result!
  assert.ok(nativeForkMessages.includes('PARENT_SEED_TURN_TOKEN_555'));
  assert.ok(nativeForkMessages.includes('PARENT_ASSISTANT_DECISION_777'));
  assert.ok(nativeForkMessages.includes('PAIRED_TOOL_PAYLOAD_888'), 'same-model full fork preserves paired tool results');
  assert.ok(nativeForkMessages.includes('[Inherited parent context]'));

  // 2. Different-model / cross-provider fork converts to portable context WITHOUT raw tool payloads!
  assert.ok(portableForkMessages.includes('PARENT_SEED_TURN_TOKEN_555'));
  assert.ok(portableForkMessages.includes('PARENT_ASSISTANT_DECISION_777'));
  assert.equal(
    portableForkMessages.includes('PAIRED_TOOL_PAYLOAD_888'),
    false,
    'incompatible-model portable fork must strip raw tool results',
  );

  // 3. fork_turns="none" starts completely fresh.
  assert.equal(noneForkMessages.includes('PARENT_SEED_TURN_TOKEN_555'), false);
  assert.equal(noneForkMessages.includes('PARENT_ASSISTANT_DECISION_777'), false);

  // 4. Risk 3: getChildDelegation preserves child's own delegated_task identity across full native fork!
  const nativeRow = ctx.use('task').listTasks(convId).find(r => r.taskName === 'native_child')!;
  assert.ok(nativeRow.childNativeId !== null);
  const delegation = await ctx.use('task').getChildDelegation(nativeRow.childNativeId as never);
  assert.equal(delegation?.delegatedTask, 'CHILD_NATIVE_FORK');
  assert.equal(delegation?.agentPath, '/root/native_child');
});

test('wait_agent handles immediate arrival, timeout, and parent abort without killing child', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-wait-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseSlow!: () => void;
  const slowGate = new Promise<void>(resolve => {
    releaseSlow = resolve;
  });
  let slowEntered = false;
  let waitEntered = false;
  let fastWaitOut = '';
  let timeoutOut = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      const lastTool = [...body.messages].reverse().find(m => m.role === 'tool');
      if (lastTool && !fastWaitOut && typeof lastTool.content === 'string' && lastTool.content.includes('timed_out')) {
        fastWaitOut = lastTool.content;
      }
      if (prompt.includes('FAST_DONE') && !timeoutOut && tools.length === 0) {
        response.end(toolCalls({ id: 'w-timeout', name: 'wait_agent', arguments: { timeout_ms: 50 } }));
        return;
      }
      if (tools.length === 1 && !timeoutOut) {
        timeoutOut = tools[0]!.content;
      }
      response.end(streamed('Wait modes done.'));
      return;
    }

    if (prompt.includes('FAST_CHILD')) {
      response.end(streamed('FAST_DONE'));
      return;
    }
    if (prompt.includes('SLOW_CHILD')) {
      slowEntered = true;
      await slowGate;
      response.end(streamed('SLOW_SURVIVED_PARENT_CANCEL'));
      return;
    }

    if (prompt.includes('TEST_WAIT_MODES')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-fast', name: 'spawn_agent', arguments: { task_name: 'fast_child', message: 'FAST_CHILD' } },
            { id: 'sp-slow', name: 'spawn_agent', arguments: { task_name: 'slow_child', message: 'SLOW_CHILD' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        response.end(toolCalls({ id: 'w-first', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('Wait done.'));
      return;
    }

    if (prompt.includes('TEST_PARENT_CANCEL_PRESERVES_CHILD')) {
      if (tools.length === 0) {
        waitEntered = true;
        response.end(toolCalls({ id: 'w-cancel', name: 'wait_agent', arguments: { timeout_ms: 60_000 } }));
        return;
      }
      response.end(streamed('Unexpected'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    taskOptions: { minWaitTimeoutMs: 50 },
    extra: [defineModule(c => { ctx = c; return { name: 'capture-wait' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_WAIT_MODES' }),
  );
  await settled(core, convId);

  const parsedFast = JSON.parse(fastWaitOut) as { message: string; timed_out: boolean };
  assert.equal(parsedFast.timed_out, false);
  assert.equal(parsedFast.message.includes('FAST_DONE'), false, 'wait_agent must NOT return raw subagent payload');

  const parsedTimeout = JSON.parse(timeoutOut) as { message: string; timed_out: boolean };
  assert.equal(parsedTimeout.timed_out, true);

  // Cancel parent turn while waiting -> wait_agent aborts WITHOUT killing slow_child!
  const cancelReqId = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: cancelReqId,
      message: 'TEST_PARENT_CANCEL_PRESERVES_CHILD',
    }),
  );
  await until(() => waitEntered && slowEntered);
  await new Promise(resolve => setTimeout(resolve, 40));
  await core.conversations.cancel({ conversationId: convId, requestId: cancelReqId });
  await settled(core, convId);

  const slowRow = ctx.use('task').listTasks(convId).find(r => r.taskName === 'slow_child')!;
  assert.equal(slowRow.status, 'running', 'parent cancel must not kill running child');

  releaseSlow();
  await until(() => {
    const rec = ctx.use('task').getTask(convId, slowRow.id);
    return Boolean(rec && rec.status === 'completed' && rec.lastAgentMessage === 'SLOW_SURVIVED_PARENT_CANCEL');
  }, 'slow child did not survive parent cancel and finish');
  await settled(core, convId);
});
