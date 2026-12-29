import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  SUBAGENT_TOOLS,
  SubmissionSchema,
  type AgentStatus,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, defineTool, type ModuleContext, Type } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { sanitizeEntriesForForkContext } from './fork-context.js';
import { resolveLayerFSBinaries } from './layerfs.js';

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

test('roles, Codex instructions, plan mode, hidden child list, and dry_run validation without project', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-roles-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const workDir = join(root, 'work');
  await mkdir(workDir, { recursive: true });
  const notesPath = join(workDir, 'notes.md');
  await writeFile(notesPath, 'TARGET_FACT_42\n');
  const outPath = join(workDir, 'worker-out.txt');

  const childToolSets: Record<string, string[]> = {};
  const childSystems: Record<string, string> = {};

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('EXPLORER_PROBE')) {
      childToolSets.explorer = toolsOf(body);
      childSystems.explorer = systemText(body);
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'exp-read', name: 'read', arguments: { path: notesPath } }));
        return;
      }
      response.end(streamed(`Explorer found: ${tools[0]!.content.trim()}`));
      return;
    }

    if (prompt.includes('WORKER_PROBE')) {
      childToolSets.worker = toolsOf(body);
      childSystems.worker = systemText(body);
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'wrk-write',
            name: 'write',
            arguments: { path: outPath, content: 'written-by-worker\n' },
          }),
        );
        return;
      }
      response.end(streamed('Worker wrote file.'));
      return;
    }

    if (prompt.includes('PLAN_MODE_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-exp', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'EXPLORER_PROBE' } },
            { id: 'sp-wrk-blocked', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'WORKER_PROBE' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        const expId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        response.end(toolCalls({ id: 'wait-exp', name: 'wait_agent', arguments: { targets: [expId] } }));
        return;
      }
      response.end(
        toolCalls({
          id: 'p-ready',
          name: 'plan_ready',
          arguments: { plan: `Plan using ${tools[2]!.content}`, steps: ['Apply fix'] },
        }),
      );
      return;
    }

    if (prompt.includes('WORK_MODE_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-dry-err', name: 'spawn_agent', arguments: { agent_type: 'worker', mode: 'dry_run', message: 'No project' } },
            { id: 'sp-wrk', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'WORKER_PROBE' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        const wrkId = (JSON.parse(tools[1]!.content) as { agent_id: string }).agent_id;
        response.end(toolCalls({ id: 'wait-wrk', name: 'wait_agent', arguments: { targets: [wrkId] } }));
        return;
      }
      response.end(streamed('Worker completed.'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let search!: (query: string) => Promise<{ sessions: unknown[] }>;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(ctx => ({ name: 'fixture-search', start() { search = q => ctx.use('memory').search(q); } }))],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.plan.set({ conversationId: convId, on: true });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PLAN_MODE_TEST' }),
  );
  const planSnap = await settled(core, convId);

  const expTools = childToolSets.explorer ?? [];
  assert.ok(expTools.includes('read') && expTools.includes('grep') && expTools.includes('codemode'));
  for (const forbidden of [...SUBAGENT_TOOLS, 'write', 'edit', 'bash', 'ask_owner', 'session_search', 'memory_remember', 'memory_revise']) {
    assert.equal(expTools.includes(forbidden), false, `explorer must not receive ${forbidden}`);
  }
  assert.match(childSystems.explorer ?? '', /explorer/i);

  const blockedCall = planSnap.items.find(i => i.type === 'tool' && i.callId === 'sp-wrk-blocked');
  assert.ok(blockedCall?.type === 'tool' && blockedCall.status === 'error');
  const waitExpCall = planSnap.items.find(i => i.type === 'tool' && i.callId === 'wait-exp');
  assert.ok(waitExpCall?.type === 'tool' && waitExpCall.output.includes('TARGET_FACT_42'));

  // Working mode: dry_run without project fails cleanly, while normal worker succeeds.
  await core.plan.set({ conversationId: convId, on: false });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'WORK_MODE_TEST' }),
  );
  const workSnap = await settled(core, convId);

  const dryErr = workSnap.items.find(i => i.type === 'tool' && i.callId === 'sp-dry-err');
  assert.ok(dryErr?.type === 'tool' && dryErr.status === 'error' && /dry_run.*project/i.test(dryErr.output));

  assert.equal(await readFile(outPath, 'utf8'), 'written-by-worker\n');
  const wrkTools = childToolSets.worker ?? [];
  assert.ok(wrkTools.includes('write') && wrkTools.includes('bash') && wrkTools.includes('codemode'));
  for (const forbidden of [...SUBAGENT_TOOLS, 'ask_owner', 'session_search', 'memory_remember', 'memory_revise']) {
    assert.equal(wrkTools.includes(forbidden), false, `worker must not receive ${forbidden}`);
  }
  assert.match(childSystems.worker ?? '', /not alone in the codebase/i);
  assert.match(childSystems.worker ?? '', /ownership/i);

  // Children never leak into conversations.list or session_search.
  assert.deepEqual((await core.conversations.list({})).conversations.map(c => c.conversationId), [convId]);
  assert.equal((await search('WORKER_PROBE')).sessions.length, 0);
});

test('maxDepth = 1 hides subagent tools from children and returns exact Codex depth error even if forced', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-depth-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { configure } = await import('@earendil-works/pi-durable');
  let childOfferedTools: string[] = [];
  let unavailableResult = '';
  let forcedDepthError = '';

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

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('CHILD_DEPTH_PROBE')) {
      if (tools.length === 0) {
        childOfferedTools = toolsOf(body);
        response.end(
          toolCalls(
            { id: 'child-nest-unavail', name: 'spawn_agent', arguments: { message: 'Nested attempt 1' } },
            { id: 'child-inject', name: 'inject_spawn_tool', arguments: {} },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        unavailableResult = tools[0]!.content;
        response.end(
          toolCalls({ id: 'child-nest-forced', name: 'spawn_agent', arguments: { message: 'Nested attempt 2' } }),
        );
        return;
      }
      forcedDepthError = tools[2]!.content;
      response.end(streamed('Child probed depth limit.'));
      return;
    }
    if (prompt.includes('PARENT_DEPTH_TEST')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-d', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'CHILD_DEPTH_PROBE' } }),
        );
        return;
      }
      if (tools.length === 1) {
        const id = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        response.end(toolCalls({ id: 'w-d', name: 'wait_agent', arguments: { targets: [id] } }));
        return;
      }
      response.end(streamed('Done.'));
      return;
    }
    response.end(streamed('OK'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env(), extra: [injectSpawnTool] });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_DEPTH_TEST' }),
  );
  await settled(core, convId);
  for (const name of SUBAGENT_TOOLS) {
    assert.equal(childOfferedTools.includes(name), false, `child must not be offered ${name}`);
  }
  assert.match(unavailableResult, /not available/i);
  assert.match(forcedDepthError, /Agent depth limit reached\. Solve the task yourself\./);
});

test('maxThreads = 6 holds slots for completed agents until close_agent; resume_agent reopens closed agents and checks limit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-limits-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const spawnedIds: string[] = [];
  let seventhError = '';
  let closeResult = '';
  let sendWhileShutdownError = '';
  let resumeResult = '';
  let resumeOverLimitError = '';
  let resumedFollowupResult = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('CHILD_SLOT_')) {
      response.end(streamed(`DONE_${prompt.trim()}`));
      return;
    }
    if (prompt.includes('CHILD_RESUMED_FOLLOWUP')) {
      const priorText = JSON.stringify(body.messages);
      response.end(streamed(`RESUMED_SAW_HISTORY:${priorText.includes('CHILD_SLOT_0')}`));
      return;
    }

    if (prompt.includes('PHASE_1_SPAWN_SIX')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            ...Array.from({ length: 6 }, (_, i) => ({
              id: `sp-${i}`,
              name: 'spawn_agent',
              arguments: { agent_type: 'explorer', message: `CHILD_SLOT_${i}` },
            })),
          ),
        );
        return;
      }
      if (tools.length === 6) {
        for (const tMsg of tools) {
          spawnedIds.push((JSON.parse(tMsg.content) as { agent_id: string }).agent_id);
        }
        // Wait for all 6 to complete individually.
        response.end(
          toolCalls(
            ...spawnedIds.map((id, i) => ({
              id: `wt-${i}`,
              name: 'wait_agent',
              arguments: { targets: [id] },
            })),
          ),
        );
        return;
      }
      if (tools.length === 12) {
        // All 6 are now `completed`, but STILL open -> 7th spawn MUST fail!
        response.end(
          toolCalls({
            id: 'sp-7-fail',
            name: 'spawn_agent',
            arguments: { agent_type: 'explorer', message: 'CHILD_SLOT_SEVEN_BLOCKED' },
          }),
        );
        return;
      }
      seventhError = tools[12]!.content;
      response.end(streamed('Verified 6-agent limit holds for completed agents.'));
      return;
    }

    if (prompt.includes('PHASE_2_CLOSE_RESUME')) {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'cls-0', name: 'close_agent', arguments: { target: spawnedIds[0]! } }));
        return;
      }
      if (tools.length === 1) {
        closeResult = tools[0]!.content;
        // send_input to shutdown agent must error and tell caller to call resume_agent first!
        response.end(
          toolCalls(
            { id: 'si-closed', name: 'send_input', arguments: { target: spawnedIds[0]!, message: 'Should fail' } },
            { id: 'sp-7-ok', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'CHILD_SLOT_7' } },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        sendWhileShutdownError = tools[1]!.content;
        const seventhId = (JSON.parse(tools[2]!.content) as { agent_id: string }).agent_id;
        spawnedIds.push(seventhId);
        // Now 6 agents are open again (1..5 + 7), so resuming agent 0 must hit maxThreads = 6!
        response.end(toolCalls({ id: 'res-over', name: 'resume_agent', arguments: { id: spawnedIds[0]! } }));
        return;
      }
      if (tools.length === 4) {
        resumeOverLimitError = tools[3]!.content;
        // Close agent 1 to free a slot before resuming agent 0.
        response.end(toolCalls({ id: 'cls-1', name: 'close_agent', arguments: { target: spawnedIds[1]! } }));
        return;
      }
      if (tools.length === 5) {
        // Now slot is free -> resume agent 0!
        response.end(toolCalls({ id: 'res-ok', name: 'resume_agent', arguments: { id: spawnedIds[0]! } }));
        return;
      }
      if (tools.length === 6) {
        resumeResult = tools[5]!.content;
        response.end(
          toolCalls({
            id: 'si-after-res',
            name: 'send_input',
            arguments: { target: spawnedIds[0]!, message: 'CHILD_RESUMED_FOLLOWUP' },
          }),
        );
        return;
      }
      if (tools.length === 7) {
        response.end(toolCalls({ id: 'wt-after-res', name: 'wait_agent', arguments: { targets: [spawnedIds[0]!] } }));
        return;
      }
      resumedFollowupResult = tools[7]!.content;
      response.end(streamed('Close and resume verified.'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PHASE_1_SPAWN_SIX' }),
  );
  await settled(core, convId);

  assert.equal(spawnedIds.length, 6);
  assert.match(seventhError, /concurrency limit reached/i);

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PHASE_2_CLOSE_RESUME' }),
  );
  await settled(core, convId);

  const parsedClose = JSON.parse(closeResult) as { previous_status: AgentStatus };
  assert.equal(parsedClose.previous_status.status, 'completed');
  assert.match(sendWhileShutdownError, /resume_agent/i);
  assert.match(resumeOverLimitError, /concurrency limit reached/i);
  const parsedResume = JSON.parse(resumeResult) as { status: AgentStatus };
  assert.equal(parsedResume.status.status, 'completed');
  assert.match(resumedFollowupResult, /RESUMED_SAW_HISTORY:true/);
});

test('fork_context copies sanitized user/assistant text, strips tool/thinking/transient reminders, and preserves M9 child delegation prompt', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-fork-ctx-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Unit check of sanitizer directly on synthetic entries with toolCall, toolResult, thinking, and transient tags.
  const sanitized = sanitizeEntriesForForkContext([
    {
      id: 1 as never,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'USER_FACT_ALPHA\n<wivyn-working-state>INTERNAL_SHOULD_STRIP</wivyn-working-state>', timestamp: 1 }],
    },
    {
      id: 2 as never,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'SECRET_REASONING_BLOCK' },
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
  ]);
  const sanitizedJson = JSON.stringify(sanitized);
  assert.ok(sanitizedJson.includes('USER_FACT_ALPHA'));
  assert.ok(sanitizedJson.includes('ASSISTANT_FACT_BETA'));
  assert.equal(sanitizedJson.includes('INTERNAL_SHOULD_STRIP'), false);
  assert.equal(sanitizedJson.includes('SECRET_REASONING_BLOCK'), false);
  assert.equal(sanitizedJson.includes('RAW_TOOL_RESULT_SECRET'), false);
  assert.equal(sanitizedJson.includes('toolCall'), false);

  // Live integration test: parent runs a tool call + text reply, then spawns fork_context=false and fork_context=true children.
  let freshChildMessages = '';
  let forkedChildMessages = '';

  const secretFile = join(root, 'secret-tool-payload.txt');
  await writeFile(secretFile, 'RAW_FILE_TOOL_PAYLOAD_DO_NOT_FORK\n');

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('CHILD_NO_FORK')) {
      freshChildMessages = JSON.stringify(body.messages);
      response.end(streamed('Fresh child done.'));
      return;
    }
    if (prompt.includes('CHILD_WITH_FORK')) {
      forkedChildMessages = JSON.stringify(body.messages);
      response.end(streamed('Forked child done.'));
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

    if (prompt.includes('PARENT_SPAWN_BOTH')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-no', name: 'spawn_agent', arguments: { agent_type: 'explorer', fork_context: false, message: 'CHILD_NO_FORK' } },
            { id: 'sp-yes', name: 'spawn_agent', arguments: { agent_type: 'explorer', fork_context: true, message: 'CHILD_WITH_FORK' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        const ids = tools.map(item => (JSON.parse(item.content) as { agent_id: string }).agent_id);
        response.end(
          toolCalls(
            { id: 'w-no', name: 'wait_agent', arguments: { targets: [ids[0]!] } },
            { id: 'w-yes', name: 'wait_agent', arguments: { targets: [ids[1]!] } },
          ),
        );
        return;
      }
      response.end(streamed('Both spawned and awaited.'));
      return;
    }
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'capture-fork' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_SEED_TURN_TOKEN_555' }),
  );
  await settled(core, convId);

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'PARENT_SPAWN_BOTH' }),
  );
  await settled(core, convId);

  assert.equal(freshChildMessages.includes('PARENT_SEED_TURN_TOKEN_555'), false, 'fork_context=false starts fresh');
  assert.equal(freshChildMessages.includes('PARENT_ASSISTANT_DECISION_777'), false);

  assert.ok(forkedChildMessages.includes('PARENT_SEED_TURN_TOKEN_555'), 'fork_context=true copies parent user text');
  assert.ok(forkedChildMessages.includes('PARENT_ASSISTANT_DECISION_777'), 'fork_context=true copies parent assistant text');
  assert.equal(
    forkedChildMessages.includes('RAW_FILE_TOOL_PAYLOAD_DO_NOT_FORK'),
    false,
    'fork_context=true must strip tool results',
  );

  // Verify M9 child delegation prompt structure: first pi.user entry in forked child is CHILD_WITH_FORK (not forked parent text)!
  const forkedRow = ctx.use('task').listTasks(convId).find(r => r.prompt === 'CHILD_WITH_FORK')!;
  assert.ok(forkedRow?.childConversationId);
  const childConv = await ctx.use('conversations').resolve(forkedRow.childConversationId);
  const childEntries = (await childConv.entries({ order: 'ascending' }, 20, undefined, BACKGROUND_CONTEXT)).items;
  assert.equal(childEntries[0]?.kind, 'wivyn.forked-context');
  const firstPiUser = childEntries.find(e => e.kind === 'pi.user');
  assert.ok(firstPiUser && JSON.stringify(firstPiUser.model).includes('CHILD_WITH_FORK'));
});

test('send_input supports queued follow-up while running and interrupt: true immediate redirect', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-send-input-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseQueueTurn1!: () => void;
  const queueTurn1Gate = new Promise<void>(resolve => {
    releaseQueueTurn1 = resolve;
  });
  let queueTurn1Entered = false;
  let interruptTurn1Entered = false;
  let queuedWaitOutput = '';
  let interruptedWaitOutput = '';
  let queuedTargetId = '';
  let interruptTargetId = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('QUEUE_TURN_1')) {
      queueTurn1Entered = true;
      await queueTurn1Gate;
      response.end(streamed('QUEUE_TURN_1_DONE'));
      return;
    }
    if (prompt.includes('QUEUE_TURN_2')) {
      response.end(streamed('QUEUE_TURN_2_FINAL'));
      return;
    }
    if (prompt.includes('INTERRUPT_TURN_1')) {
      interruptTurn1Entered = true;
      // Hang open until aborted by interrupt=true!
      response.write(chunk({ role: 'assistant', content: 'working slowly...' }, null));
      return;
    }
    if (prompt.includes('INTERRUPT_REDIRECT_2')) {
      response.end(streamed('REDIRECTED_ANSWER_99'));
      return;
    }

    if (prompt.includes('TEST_QUEUE_WHILE_RUNNING')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-q', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'QUEUE_TURN_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        queuedTargetId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        await until(() => queueTurn1Entered);
        response.end(
          toolCalls({
            id: 'si-q',
            name: 'send_input',
            arguments: { target: queuedTargetId, message: 'QUEUE_TURN_2', interrupt: false },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        releaseQueueTurn1();
        response.end(toolCalls({ id: 'wt-q', name: 'wait_agent', arguments: { targets: [queuedTargetId] } }));
        return;
      }
      queuedWaitOutput = tools[2]!.content;
      response.end(streamed('Queue test complete.'));
      return;
    }

    if (prompt.includes('TEST_INTERRUPT_WHILE_RUNNING')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({ id: 'sp-i', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'INTERRUPT_TURN_1' } }),
        );
        return;
      }
      if (tools.length === 1) {
        interruptTargetId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        await until(() => interruptTurn1Entered);
        response.end(
          toolCalls({
            id: 'si-i',
            name: 'send_input',
            arguments: { target: interruptTargetId, message: 'INTERRUPT_REDIRECT_2', interrupt: true },
          }),
        );
        return;
      }
      if (tools.length === 2) {
        response.end(toolCalls({ id: 'wt-i', name: 'wait_agent', arguments: { targets: [interruptTargetId] } }));
        return;
      }
      interruptedWaitOutput = tools[2]!.content;
      response.end(streamed('Interrupt test complete.'));
      return;
    }

    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  const core = await openCore(root, { env: server.env() });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_QUEUE_WHILE_RUNNING' }),
  );
  await settled(core, convId);
  assert.match(queuedWaitOutput, /QUEUE_TURN_2_FINAL/, 'wait_agent must settle on queued follow-up completion');

  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_INTERRUPT_WHILE_RUNNING' }),
  );
  await settled(core, convId);
  assert.match(interruptedWaitOutput, /REDIRECTED_ANSWER_99/, 'interrupt: true must abort running turn and complete redirected message');
});

test('wait_agent handles immediate final, multi-target first-final, timeout, and parent abort without killing child', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-wait-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  let releaseSlow!: () => void;
  const slowGate = new Promise<void>(resolve => {
    releaseSlow = resolve;
  });
  let slowEntered = false;
  let waitEntered = false;
  let firstFinalOut = '';
  let timeoutOut = '';
  let notFoundOut = '';
  let slowId = '';

  const server = await gateway(async (body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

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
            { id: 'sp-fast', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'FAST_CHILD' } },
            { id: 'sp-slow', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'SLOW_CHILD' } },
          ),
        );
        return;
      }
      if (tools.length === 2) {
        const fastId = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        slowId = (JSON.parse(tools[1]!.content) as { agent_id: string }).agent_id;
        response.end(
          toolCalls(
            { id: 'w-multi', name: 'wait_agent', arguments: { targets: [fastId, slowId] } },
            { id: 'w-missing', name: 'wait_agent', arguments: { targets: ['00000000-0000-4000-8000-000000000000'] } },
          ),
        );
        return;
      }
      if (tools.length === 4) {
        firstFinalOut = tools[2]!.content;
        notFoundOut = tools[3]!.content;
        // Timeout waiting on still-running slow child (50ms test override).
        response.end(
          toolCalls({ id: 'w-timeout', name: 'wait_agent', arguments: { targets: [slowId], timeout_ms: 50 } }),
        );
        return;
      }
      timeoutOut = tools[4]!.content;
      response.end(streamed('Wait modes done.'));
      return;
    }

    if (prompt.includes('TEST_PARENT_CANCEL_PRESERVES_CHILD')) {
      if (tools.length === 0) {
        waitEntered = true;
        response.end(toolCalls({ id: 'w-cancel', name: 'wait_agent', arguments: { targets: [slowId], timeout_ms: 60_000 } }));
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

  const parsedMulti = JSON.parse(firstFinalOut) as { status: Record<string, AgentStatus>; timed_out: boolean };
  assert.equal(parsedMulti.timed_out, false);
  assert.equal(Object.keys(parsedMulti.status).length, 1, 'multi-target wait returns as soon as first target finishes');
  assert.equal(Object.values(parsedMulti.status)[0]?.status, 'completed');

  const parsedMissing = JSON.parse(notFoundOut) as { status: Record<string, AgentStatus>; timed_out: boolean };
  assert.equal(parsedMissing.timed_out, false);
  assert.equal(parsedMissing.status['00000000-0000-4000-8000-000000000000']?.status, 'not_found');

  const parsedTimeout = JSON.parse(timeoutOut) as { status: Record<string, AgentStatus>; timed_out: boolean };
  assert.equal(parsedTimeout.timed_out, true);
  assert.deepEqual(parsedTimeout.status, {});

  // Now start a parent turn that calls wait_agent on slowId, then cancel the parent turn!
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

  // Child MUST still be running (parent abort did not kill it), and completes once released!
  assert.equal(ctx.use('task').getTask(convId, slowId)?.status, 'running');
  releaseSlow();
  await until(() => ctx.use('task').getTask(convId, slowId)?.status === 'completed');
  assert.match(ctx.use('task').getTask(convId, slowId)?.resultSummary ?? '', /SLOW_SURVIVED_PARENT_CANCEL/);
  await settled(core, convId);
});

test('model and reasoning_effort overrides allow only configured gateway models or ModelSlots and reject unconfigured names', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const observedModels: Record<string, string | undefined> = {};
  let unconfiguredError = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('MODEL_SLOT_EXPLORER')) {
      observedModels.explorerSlot = body.model;
      response.end(streamed('Explorer slot OK'));
      return;
    }
    if (prompt.includes('MODEL_EXPLICIT_OVERRIDE')) {
      observedModels.explicit = body.model;
      response.end(streamed('Explicit override OK'));
      return;
    }
    if (prompt.includes('TEST_MODELS')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-slot', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'MODEL_SLOT_EXPLORER' } },
            {
              id: 'sp-explicit',
              name: 'spawn_agent',
              arguments: {
                agent_type: 'worker',
                model: 'worker-pro',
                reasoning_effort: 'high',
                message: 'MODEL_EXPLICIT_OVERRIDE',
              },
            },
            {
              id: 'sp-bad',
              name: 'spawn_agent',
              arguments: { agent_type: 'explorer', model: 'unconfigured-rogue-model', message: 'SHOULD_NOT_RUN' },
            },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        unconfiguredError = tools[2]!.content;
        const id1 = (JSON.parse(tools[0]!.content) as { agent_id: string }).agent_id;
        const id2 = (JSON.parse(tools[1]!.content) as { agent_id: string }).agent_id;
        response.end(
          toolCalls(
            { id: 'w-1', name: 'wait_agent', arguments: { targets: [id1] } },
            { id: 'w-2', name: 'wait_agent', arguments: { targets: [id2] } },
          ),
        );
        return;
      }
      response.end(streamed('Model overrides verified.'));
      return;
    }
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    extra: [defineModule(c => { ctx = c; return { name: 'capture-models' }; })],
  });
  t.after(() => core.close());

  await core.models.save({
    gateway: {
      name: 'TestGateway',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: 'test-key',
      models: [
        { id: 'main-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
        { id: 'fast-explorer', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
        { id: 'worker-pro', contextWindow: 128_000, maxTokens: 8_192, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], images: false },
      ],
    },
    defaultModel: 'main-model',
    compaction: { enabled: true, thresholdPercent: 85 },
    slots: {
      subagentExplorer: 'fast-explorer',
    },
  });

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'TEST_MODELS' }),
  );
  await settled(core, convId);

  assert.equal(observedModels.explorerSlot, 'fast-explorer', 'explorer role uses configured subagentExplorer slot');
  assert.equal(observedModels.explicit, 'worker-pro', 'explicit configured gateway model override works');
  assert.match(unconfiguredError, /not configured/i);
  const workerRow = ctx.use('task').listTasks(convId).find(r => r.prompt === 'MODEL_EXPLICIT_OVERRIDE');
  assert.equal(workerRow?.modelId, 'worker-pro');
  assert.equal(workerRow?.thinkingLevel, 'high');
});

test('LayerFS parallel workers auto-merge clean edits, stage dry_run branches for agent_branch, and clean up mounts on close_agent', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-m11-layerfs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'shared.txt'), 'line1\nline2\nline3\nline4\nline5\n');

  let stagedBranch = '';
  let parentExecutedWorkerTools = false;
  let spawnedIds: string[] = [];
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    // M6: Route completion reports BEFORE matching child prompts so reports never trigger worker mutations on parent.
    if (prompt.startsWith('[Subagent ')) {
      response.end(streamed('Ack'));
      return;
    }

    if (prompt === 'LFS_WORKER_TOP') {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'w-top',
            name: 'edit',
            arguments: { path: 'shared.txt', edits: [{ oldText: 'line1', newText: 'LINE_ONE' }] },
          }),
        );
        return;
      }
      response.end(streamed('Top updated.'));
      return;
    }
    if (prompt === 'LFS_WORKER_BOTTOM') {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'w-bot',
            name: 'edit',
            arguments: { path: 'shared.txt', edits: [{ oldText: 'line5', newText: 'LINE_FIVE' }] },
          }),
        );
        return;
      }
      response.end(streamed('Bottom updated.'));
      return;
    }
    if (prompt === 'LFS_DRY_RUN') {
      if (tools.length === 0) {
        response.end(toolCalls({ id: 'w-dry', name: 'write', arguments: { path: 'staged.txt', content: 'staged-only\n' } }));
        return;
      }
      response.end(streamed('Dry run staged.'));
      return;
    }
    if (prompt === 'RUN_LFS_MERGE') {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            { id: 'sp-top', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'LFS_WORKER_TOP' } },
            { id: 'sp-bot', name: 'spawn_agent', arguments: { agent_type: 'worker', message: 'LFS_WORKER_BOTTOM' } },
            { id: 'sp-dry', name: 'spawn_agent', arguments: { agent_type: 'worker', mode: 'dry_run', message: 'LFS_DRY_RUN' } },
          ),
        );
        return;
      }
      if (tools.length === 3) {
        spawnedIds = tools.map(item => (JSON.parse(item.content) as { agent_id: string }).agent_id);
        response.end(
          toolCalls(
            { id: 'wt-top', name: 'wait_agent', arguments: { targets: [spawnedIds[0]!] } },
            { id: 'wt-bot', name: 'wait_agent', arguments: { targets: [spawnedIds[1]!] } },
            { id: 'wt-dry', name: 'wait_agent', arguments: { targets: [spawnedIds[2]!] } },
          ),
        );
        return;
      }
      if (tools.length === 6) {
        const dryRes = JSON.parse(tools[5]!.content) as { status: Record<string, { stagedBranch?: string }> };
        stagedBranch = Object.values(dryRes.status)[0]?.stagedBranch ?? '';
        response.end(
          toolCalls(
            { id: 'br-apply', name: 'agent_branch', arguments: { action: 'apply', branch: stagedBranch } },
            ...spawnedIds.map((id, i) => ({ id: `cl-${i}`, name: 'close_agent', arguments: { target: id } })),
          ),
        );
        return;
      }
      response.end(streamed('All LayerFS workflows verified.'));
      return;
    }
    if (body.messages.some(m => m.role === 'tool' && String(m.content).includes('w-top'))) {
      parentExecutedWorkerTools = true;
    }
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx = c; return { name: 'capture-lfs-test' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
  await core.conversations.submit(
    SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: randomUUID(), message: 'RUN_LFS_MERGE' }),
  );
  await settled(core, convId);

  assert.equal(parentExecutedWorkerTools, false, 'parent must never execute worker file mutations');
  assert.equal(await readFile(join(project, 'shared.txt'), 'utf8'), 'LINE_ONE\nline2\nline3\nline4\nLINE_FIVE\n');
  assert.ok(stagedBranch, 'dry_run must produce a staged branch');
  assert.equal(await readFile(join(project, 'staged.txt'), 'utf8'), 'staged-only\n');
  for (const id of spawnedIds) {
    const rec = ctx.use('task').getTask(convId, id);
    assert.equal(rec?.status, 'shutdown');
    assert.equal(rec?.cleanupPending, false);
    assert.equal(rec?.workspaceMountPath, null);
  }
});
