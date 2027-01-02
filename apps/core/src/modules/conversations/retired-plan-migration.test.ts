import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { AgentDoc, type Conversation } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT as context,
  defineModule,
  type ModuleContext,
} from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { SubagentDoc } from '../task/index.js';
import { Admissions, newEntry, Registry } from './registry.js';
import {
  LEGACY_PLANNING_CHILD_INSTRUCTION,
  LegacyPlanDoc,
  RETIRED_PLAN_TOOL,
  restoreWorkingModelTools,
} from './retired-plan-migration.js';

type GatewayBody = {
  model: string;
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function?: { name?: string }; name?: string }>;
};

const toolsOf = (body: GatewayBody): string[] =>
  (body.tools ?? [])
    .map(tool => tool.function?.name ?? tool.name ?? '')
    .filter(Boolean);

const submitOf = (conversationId: string, message: string) =>
  SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message });

function captureContext() {
  let captured: ModuleContext | undefined;
  const mod = defineModule(ctx => {
    captured = ctx;
    return { name: 'test-plan-migration-capture' };
  });
  return {
    mod,
    get ctx(): ModuleContext {
      if (!captured) throw new Error('ModuleContext not captured');
      return captured;
    },
  };
}

test('restoreWorkingModelTools restores array and object filters while stripping retired tools', () => {
  assert.equal(
    restoreWorkingModelTools(
      { remove: ['write', 'edit', 'bash'], add: [RETIRED_PLAN_TOOL] },
      ['write', 'edit', 'bash'],
    ),
    undefined,
  );

  assert.deepEqual(
    restoreWorkingModelTools(
      {
        remove: ['web_fetch', 'write', 'edit', 'agent_branch'],
        add: ['schedule_capture', RETIRED_PLAN_TOOL, 'agent_branch'],
      },
      ['write', 'edit', 'agent_branch'],
    ),
    { remove: ['web_fetch'], add: ['schedule_capture'] },
  );

  assert.deepEqual(
    restoreWorkingModelTools(
      ['read', 'grep', RETIRED_PLAN_TOOL, 'agent_branch'],
      ['write', 'edit', 'read', 'agent_branch', 'send_input', 'close_agent', 'resume_agent'],
    ),
    ['read', 'grep', 'write', 'edit'],
  );

  assert.deepEqual(
    restoreWorkingModelTools(
      ['read', 'grep', RETIRED_PLAN_TOOL, 'ask_owner'],
      ['write', 'edit', 'ask_owner', 'spawn_agent', 'memory_write', 'agent_branch'],
      {
        isPermitted: name => !['ask_owner', 'spawn_agent', 'memory_write'].includes(name),
      },
    ),
    ['read', 'grep', 'write', 'edit'],
  );
});

test('reopening persisted mid-planning conversations twice restores hidden tools across object/array filters, archived roots, children, and pulse without losing todos or transcript', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-retired-plan-'));
  const bodies: GatewayBody[] = [];
  const server = await gateway((body: GatewayBody, res) => {
    bodies.push(body);
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastUser.includes('SEED_TODOS') && toolMsgs.length === 0) {
      res.end(
        toolCalls({
          id: 'todo_seed_1',
          name: 'todo_write',
          arguments: {
            todos: [
              { content: 'Keep step one', status: 'in_progress' },
              { content: 'Keep step two', status: 'pending' },
            ],
          },
        }),
      );
      return;
    }
    res.end(streamed('Migration verified.'));
  });

  const configureModels = async (core: Awaited<ReturnType<typeof openCore>>) => {
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'offline-test-key',
        models: [{ id: 'm', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
      },
      defaultModel: 'm',
    });
  };

  let objectConvId = '';
  let arrayConvId = '';
  let archivedConvId = '';
  let childConvId = '';
  let childNativeId!: Conversation['id'];
  let pulseNativeId!: Conversation['id'];

  try {
  // Phase 1: create conversations, transcript, todos, and seed legacy `wivyn.plan` + `AgentDoc.modelTools` state.
  {
    const cap = captureContext();
    const core = await openCore(root, { extra: [cap.mod] });
    try {
      await configureModels(core);
      objectConvId = await core.root();
      // Create real transcript + todos on objectConvId before seeding legacy plan state.
      const seedReq = submitOf(objectConvId, 'SEED_TODOS please');
      await core.conversations.submit(seedReq);
      await settled(core, objectConvId);

      const arrayConv = await core.conversations.create({ conversationId: randomUUID() });
      arrayConvId = arrayConv.conversationId;

      const archivedConv = await core.conversations.create({ conversationId: randomUUID() });
      archivedConvId = archivedConv.conversationId;
      await core.conversations.update({
        action: 'archive',
        conversationId: archivedConvId,
        archived: true,
      });

      const ctx = cap.ctx;
      const harness = ctx.harness();
      const conversations = ctx.use('conversations');

      // Seed object filter + pre-existing removal + dynamically added tool + handed-in plan.
      const objHandle = await conversations.resolve(objectConvId);
      await objHandle.commit(async tx => {
        const agent = await tx.doc(AgentDoc, objHandle.id);
        agent.modelTools = {
          remove: ['web_fetch', 'write', 'edit', 'bash', 'agent_branch'],
          add: ['schedule_capture', RETIRED_PLAN_TOOL],
        };
        const plan = await tx.doc(LegacyPlanDoc, objHandle.id);
        plan.on = true;
        plan.removed = ['write', 'edit', 'bash', 'agent_branch', 'send_input'];
        plan.ready = 'legacy-plan-call-1';
        plan.text = '## Legacy Plan\n1. Keep step one\n2. Keep step two';
        plan.steps = ['keep step one', 'keep step two'];
      }, context);

      // Seed array filter with plan_ready + retired tools in removed.
      const arrHandle = await conversations.resolve(arrayConvId);
      await arrHandle.commit(async tx => {
        const agent = await tx.doc(AgentDoc, arrHandle.id);
        agent.modelTools = ['read', 'grep', RETIRED_PLAN_TOOL, 'agent_branch'];
        const plan = await tx.doc(LegacyPlanDoc, arrHandle.id);
        plan.on = true;
        plan.removed = ['write', 'edit', 'agent_branch', 'close_agent', 'resume_agent'];
        plan.ready = null;
      }, context);

      // Seed archived root conversation mid-planning.
      const archHandle = await conversations.resolve(archivedConvId);
      await archHandle.commit(async tx => {
        const agent = await tx.doc(AgentDoc, archHandle.id);
        agent.modelTools = { remove: ['write', 'edit'], add: [RETIRED_PLAN_TOOL] };
        const plan = await tx.doc(LegacyPlanDoc, archHandle.id);
        plan.on = true;
        plan.removed = ['write', 'edit'];
        plan.ready = null;
      }, context);

      // Seed a hidden child conversation mid-planning with disallowed child tools in removed & modelTools.
      const childHandle = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          init: async (tx, native) => {
            childConvId = await conversations.child(tx, native, {
              parent: objectConvId,
              title: 'Legacy child',
              requestId: randomUUID(),
              message: 'Child work',
              backgroundTaskId: randomUUID(),
            });
          },
        },
        context,
      );
      childNativeId = childHandle.id;
      await childHandle.commit(async tx => {
        const agent = await tx.doc(AgentDoc, childNativeId);
        agent.tools = ['read', 'grep', 'write', 'edit', 'ask_owner', 'spawn_agent', 'memory_write', RETIRED_PLAN_TOOL];
        agent.modelTools = ['read', 'grep', RETIRED_PLAN_TOOL, 'ask_owner'];
        const plan = await tx.doc(LegacyPlanDoc, childNativeId);
        plan.on = true;
        plan.removed = ['write', 'edit', 'ask_owner', 'spawn_agent', 'memory_write', 'agent_branch'];
        plan.ready = null;
      }, context);

      // Seed a pulse exploration conversation mid-planning.
      const pulseConv = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          init: async (tx, native) => {
            const pulseConvId = randomUUID();
            const doc = await tx.doc(Admissions, native);
            doc.conversationId = pulseConvId;
            const reg = await tx.doc(Registry);
            reg.conversations.push({
              ...newEntry(pulseConvId, ctx.now()),
              title: 'Pulse exploration',
              nativeId: native,
              origin: 'pulse',
            });
          },
        },
        context,
      );
      pulseNativeId = pulseConv.id;
      await pulseConv.commit(async tx => {
        const agent = await tx.doc(AgentDoc, pulseNativeId);
        agent.modelTools = {
          remove: ['write', 'edit', 'routine_report_silent'],
          add: [RETIRED_PLAN_TOOL],
        };
        const plan = await tx.doc(LegacyPlanDoc, pulseNativeId);
        plan.on = true;
        plan.removed = ['write', 'edit'];
        plan.ready = null;
      }, context);
    } finally {
      await core.close();
    }
  }

  // Phase 2 & Phase 3: reopen TWICE and verify clean idempotent migration + real provider requests.
  for (const reopenPass of [1, 2] as const) {
    const cap = captureContext();
    const core = await openCore(root, { extra: [cap.mod] });
    try {
      const ctx = cap.ctx;
      const harness = ctx.harness();
      const conversations = ctx.use('conversations');

      // 1. Object filter root: pre-existing removal (`web_fetch`) & dynamic add (`schedule_capture`) kept,
      // planning removals restored, `plan_ready` stripped, `wivyn.plan` cleared, todos & transcript intact.
      const objHandle = await conversations.resolve(objectConvId);
      const objAgent = await harness.snapshot(AgentDoc, objHandle.id, context);
      const objPlan = await harness.snapshot(LegacyPlanDoc, objHandle.id, context);
      assert.deepEqual(objAgent?.modelTools, {
        remove: ['web_fetch'],
        add: ['schedule_capture'],
      });
      assert.equal(objPlan?.on, false);
      assert.deepEqual(objPlan?.removed, []);
      assert.equal(objPlan?.ready, null);
      assert.equal(objPlan?.text, null);

      const todos = await core.todo.read({ conversationId: objectConvId });
      assert.deepEqual(todos.todos, [
        { content: 'Keep step one', status: 'in_progress' },
        { content: 'Keep step two', status: 'pending' },
      ]);
      const snap = await core.conversations.snapshot({ conversationId: objectConvId });
      assert.ok(snap.items.length >= 2, 'transcript history must stay intact');

      // 2. Array filter root: `write` & `edit` restored, retired tools stripped.
      const arrHandle = await conversations.resolve(arrayConvId);
      const arrAgent = await harness.snapshot(AgentDoc, arrHandle.id, context);
      const arrPlan = await harness.snapshot(LegacyPlanDoc, arrHandle.id, context);
      assert.deepEqual(arrAgent?.modelTools, ['read', 'grep', 'write', 'edit']);
      assert.equal(arrPlan?.on, false);
      assert.deepEqual(arrPlan?.removed, []);

      // 3. Archived root: empty object filter deleted, plan cleared.
      const archHandle = await conversations.resolve(archivedConvId);
      const archAgent = await harness.snapshot(AgentDoc, archHandle.id, context);
      const archPlan = await harness.snapshot(LegacyPlanDoc, archHandle.id, context);
      assert.equal(archAgent?.modelTools, undefined);
      assert.equal(archPlan?.on, false);
      assert.deepEqual(archPlan?.removed, []);

      // 4. Child conversation: `write` & `edit` restored, ordinary child restrictions reapplied.
      const childAgent = await harness.snapshot(AgentDoc, childNativeId, context);
      const childPlan = await harness.snapshot(LegacyPlanDoc, childNativeId, context);
      assert.deepEqual(childAgent?.modelTools, ['read', 'grep', 'write', 'edit']);
      assert.deepEqual(childAgent?.tools, ['read', 'grep', 'write', 'edit']);
      assert.equal(childPlan?.on, false);
      assert.deepEqual(childPlan?.removed, []);
      assert.ok(childConvId.length > 0);

      // 5. Pulse exploration conversation: hidden tools restored, exploration tools preserved/reapplied.
      const pulseAgent = await harness.snapshot(AgentDoc, pulseNativeId, context);
      const pulsePlan = await harness.snapshot(LegacyPlanDoc, pulseNativeId, context);
      assert.deepEqual(pulseAgent?.modelTools, {
        add: ['exploration_defer'],
        remove: ['routine_report_silent'],
      });
      assert.equal(pulsePlan?.on, false);
      assert.deepEqual(pulsePlan?.removed, []);

      // 6. On the second reopen, verify real provider requests actually offer restored write/edit
      //    tools and exclude retired tools & preserved removals.
      if (reopenPass === 2) {
        const beforeObj = bodies.length;
        const reqObj = submitOf(objectConvId, 'Proceed with edits');
        await core.conversations.submit(reqObj);
        await settled(core, objectConvId);
        const offeredObj = toolsOf(bodies[beforeObj]!);
        assert.ok(offeredObj.includes('write'), 'object filter must restore write to provider request');
        assert.ok(offeredObj.includes('edit'), 'object filter must restore edit to provider request');
        assert.ok(offeredObj.includes('bash'), 'object filter must restore bash to provider request');
        assert.ok(offeredObj.includes('schedule_capture'), 'dynamically added tool must stay offered');
        assert.ok(!offeredObj.includes('web_fetch'), 'pre-existing removal must stay excluded');
        assert.ok(!offeredObj.includes(RETIRED_PLAN_TOOL), 'plan_ready must not be offered');
        assert.ok(!offeredObj.includes('agent_branch'), 'retired agent_branch must not be offered');
        assert.ok(!offeredObj.includes('send_input'), 'retired send_input must not be offered');

        const beforeArr = bodies.length;
        const reqArr = submitOf(arrayConvId, 'Edit with array filter');
        await core.conversations.submit(reqArr);
        await settled(core, arrayConvId);
        const offeredArr = toolsOf(bodies[beforeArr]!);
        assert.deepEqual(offeredArr, ['read', 'grep', 'write', 'edit']);
      }
    } finally {
      await core.close();
    }
  }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('historical fork from a pre-migration mid-planning entry sanitizes inherited modelTools and clears LegacyPlanDoc immediately', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-retired-plan-fork-'));
  const bodies: GatewayBody[] = [];
  const server = await gateway((body: GatewayBody, res) => {
    bodies.push(body);
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (lastUser.includes('TURN_ONE') && toolMsgs.length === 0) {
      res.end(
        toolCalls({
          id: 'todo_hist_1',
          name: 'todo_write',
          arguments: { todos: [{ content: 'Historical todo', status: 'pending' }] },
        }),
      );
      return;
    }
    res.end(streamed('Done.'));
  });

  const configureModels = async (core: Awaited<ReturnType<typeof openCore>>) => {
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'offline-test-key',
        models: [{ id: 'm', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
      },
      defaultModel: 'm',
    });
  };

  let convId = '';
  let turn1RequestId = '';

  try {
  // Phase 1: run Turn 1 while legacy plan mode is active in `wivyn.plan` and `AgentDoc.modelTools`.
  {
    const cap = captureContext();
    const core = await openCore(root, { extra: [cap.mod] });
    try {
      await configureModels(core);
      convId = await core.root();
      const handle = await cap.ctx.use('conversations').resolve(convId);
      await handle.commit(async tx => {
        const agent = await tx.doc(AgentDoc, handle.id);
        agent.modelTools = {
          remove: ['write', 'edit', 'bash', 'agent_branch'],
          add: [RETIRED_PLAN_TOOL],
        };
        const plan = await tx.doc(LegacyPlanDoc, handle.id);
        plan.on = true;
        plan.removed = ['write', 'edit', 'bash', 'agent_branch'];
        plan.ready = 'hist-plan-1';
        plan.text = 'Historical plan text';
      }, context);

      const req1 = submitOf(convId, 'TURN_ONE in old plan mode');
      turn1RequestId = req1.requestId;
      await core.conversations.submit(req1);
      await settled(core, convId);
    } finally {
      await core.close();
    }
  }

  // Phase 2: reopen (migrates root's head), run Turn 2, then fork at Turn 1 (whose `asOf` snapshot
  // still carried the pre-migration `wivyn.plan` and hidden `modelTools`).
  let forkId = '';
  {
    const cap = captureContext();
    const core = await openCore(root, { extra: [cap.mod] });
    try {
      const req2 = submitOf(convId, 'TURN_TWO after migration');
      await core.conversations.submit(req2);
      await settled(core, convId);

      const forked = await core.conversations.fork({
        conversationId: convId,
        requestId: turn1RequestId,
        title: 'Fork from historical plan turn',
      });
      forkId = forked.conversationId;

      const harness = cap.ctx.harness();
      const forkHandle = await cap.ctx.use('conversations').resolve(forkId);
      const forkAgent = await harness.snapshot(AgentDoc, forkHandle.id, context);
      const forkPlan = await harness.snapshot(LegacyPlanDoc, forkHandle.id, context);
      assert.equal(forkAgent?.modelTools, undefined, 'fork must immediately restore hidden tools');
      assert.equal(forkPlan?.on, false, 'fork must immediately clear legacy plan state');
      assert.deepEqual(forkPlan?.removed, []);

      const forkTodos = await core.todo.read({ conversationId: forkId });
      assert.deepEqual(forkTodos.todos, [{ content: 'Historical todo', status: 'pending' }]);

      const beforeForkTurn = bodies.length;
      const reqFork = submitOf(forkId, 'Execute work on fork');
      await core.conversations.submit(reqFork);
      await settled(core, forkId);
      const offeredFork = toolsOf(bodies[beforeForkTurn]!);
      assert.ok(offeredFork.includes('write'), 'fork provider request must offer restored write');
      assert.ok(offeredFork.includes('edit'), 'fork provider request must offer restored edit');
      assert.ok(!offeredFork.includes(RETIRED_PLAN_TOOL), 'fork must exclude plan_ready');
      assert.ok(!offeredFork.includes('agent_branch'), 'fork must exclude agent_branch');
    } finally {
      await core.close();
    }
  }

  // Phase 3: reopen again and confirm the fork stays clean.
  {
    const cap = captureContext();
    const core = await openCore(root, { extra: [cap.mod] });
    try {
      const harness = cap.ctx.harness();
      const forkHandle = await cap.ctx.use('conversations').resolve(forkId);
      const forkAgent = await harness.snapshot(AgentDoc, forkHandle.id, context);
      const forkPlan = await harness.snapshot(LegacyPlanDoc, forkHandle.id, context);
      assert.equal(forkAgent?.modelTools, undefined);
      assert.equal(forkPlan?.on, false);
    } finally {
      await core.close();
    }
  }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('Astra M1: legacy planning-created child with restricted AgentDoc.tools, cleared modelTools/PlanDoc, and Plan Mode instructions restores ordinary child tools and instructions and runs followup_task', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-retired-plan-child-m1-'));
  const projectDir = join(root, 'project');
  await mkdir(projectDir, { recursive: true });

  const childFollowupBodies: GatewayBody[] = [];
  const server = await gateway((body: GatewayBody, res) => {
    const systemText = body.messages
      .filter(m => m.role === 'system')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    // Child conversation turn detection (ordinary or legacy child system prompt).
    const isChildRequest = systemText.includes('/root/planner_child');
    if (isChildRequest) {
      if (lastUser.includes('FOLLOWUP_WRITE_TASK')) {
        childFollowupBodies.push(body);
        if (toolMsgs.length === 0) {
          res.end(
            toolCalls({
              id: 'child_write_1',
              name: 'write',
              arguments: { path: 'restored.txt', content: 'PLANNING_CHILD_RESTORED' },
            }),
          );
          return;
        }
        res.end(streamed('Wrote restored.txt successfully.'));
        return;
      }
      res.end(streamed('Initial exploration complete.'));
      return;
    }

    // Root conversation turns.
    if (lastUser.includes('SPAWN_PLANNER_CHILD') && toolMsgs.length === 0) {
      res.end(
        toolCalls({
          id: 'spawn_planner_1',
          name: 'spawn_agent',
          arguments: {
            task_name: 'planner_child',
            message: 'Inspect repository layout',
            fork_turns: 'none',
          },
        }),
      );
      return;
    }
    if (lastUser.includes('FOLLOWUP_PLANNER_CHILD') && toolMsgs.length === 0) {
      res.end(
        toolCalls({
          id: 'followup_planner_1',
          name: 'followup_task',
          arguments: {
            target: '/root/planner_child',
            message: 'FOLLOWUP_WRITE_TASK: create restored.txt',
          },
        }),
      );
      return;
    }
    res.end(streamed('Root acknowledged.'));
  });

  const configureModels = async (core: Awaited<ReturnType<typeof openCore>>) => {
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        apiKey: 'offline-test-key',
        models: [{ id: 'm', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false }],
      },
      defaultModel: 'm',
    });
  };

  let convId = '';
  let childNativeId = 0 as Conversation['id'];

  try {
    // Phase 1: spawn a real subagent in a project workspace, wait for it to settle,
    // then overwrite its persisted docs to the EXACT historical `e764eda2` planning-child shape.
    {
      const cap = captureContext();
      const core = await openCore(root, { extra: [cap.mod] });
      try {
        await configureModels(core);
        const created = await core.conversations.create({
          conversationId: randomUUID(),
          cwd: projectDir,
        });
        convId = created.conversationId;

        await core.conversations.submit(submitOf(convId, 'SPAWN_PLANNER_CHILD'));
        await settled(core, convId);
        await until(
          () => cap.ctx.use('task').listTasks(convId).some(
            t => t.taskName === 'planner_child' && t.status === 'completed' && t.reportedAt !== null,
          ),
          'planner_child did not complete and report initial turn',
        );
        await settled(core, convId);

        const taskRow = cap.ctx.use('task').listTasks(convId).find(t => t.taskName === 'planner_child')!;
        assert.ok(taskRow.childNativeId);
        childNativeId = taskRow.childNativeId as Conversation['id'];

        const childHandle = await cap.ctx.harness().conversation(childNativeId, context);
        assert.ok(childHandle);
        await childHandle.commit(async tx => {
          const subDoc = (await tx.doc(SubagentDoc, childNativeId)) as Record<string, unknown>;
          subDoc.parentPlanning = true;
          subDoc.workspaceMode = 'shared';

          const agent = await tx.doc(AgentDoc, childNativeId);
          agent.tools = [
            'read',
            'grep',
            'glob',
            'send_message',
            'wait_agent',
            'list_agents',
            'memory_recall',
          ];
          delete agent.modelTools;
          agent.instructions = [
            'You are a subagent running at path `/root/planner_child` (task name: `planner_child`).',
            `${LEGACY_PLANNING_CHILD_INSTRUCTION} Do not attempt to modify files or run state-changing commands.`,
            'You can communicate within your conversation tree using `send_message`.',
          ].join('\n');

          const plan = await tx.doc(LegacyPlanDoc, childNativeId);
          plan.on = false;
          plan.removed = [];
          plan.ready = null;
          plan.text = null;
          plan.steps = [];
        }, context);
      } finally {
        await core.close();
      }
    }

    // Reset user_version to pre-migration (4) so both startup migration paths run cleanly on upgrade.
    const tasksDbPath = join(root, 'data', 'modules', 'task', 'tasks.sqlite');
    const db = new DatabaseSync(tasksDbPath);
    db.exec('ALTER TABLE subagents DROP COLUMN working_dir');
    db.exec('ALTER TABLE subagents DROP COLUMN promoted');
    db.exec('PRAGMA user_version = 4');
    db.close();

    // Phase 2: reopen upgraded Core, verify ordinary child tools & instructions were restored
    // (preserving general child restrictions), and run a real `followup_task` that writes a file.
    {
      const cap = captureContext();
      const core = await openCore(root, { extra: [cap.mod] });
      try {
        await cap.ctx.use('conversations').recovered();
        const harness = cap.ctx.harness();
        const [agentSnap, subSnap] = await Promise.all([
          harness.snapshot(AgentDoc, childNativeId, context),
          harness.snapshot(SubagentDoc, childNativeId, context),
        ]);

        assert.equal(
          'parentPlanning' in (subSnap as Record<string, unknown>),
          false,
          'parentPlanning marker must be stripped after migration',
        );
        assert.ok(Array.isArray(agentSnap?.tools), 'child AgentDoc.tools must remain an explicit list');
        const childTools = agentSnap!.tools as string[];
        assert.ok(childTools.includes('write'), 'restored child tools must include write');
        assert.ok(childTools.includes('edit'), 'restored child tools must include edit');
        assert.ok(childTools.includes('bash'), 'restored child tools must include bash');
        assert.ok(!childTools.includes('spawn_agent'), 'child must not regain spawn_agent');
        assert.ok(!childTools.includes('followup_task'), 'child must not regain followup_task');
        assert.ok(!childTools.includes('interrupt_agent'), 'child must not regain interrupt_agent');
        assert.ok(!childTools.includes('ask_owner'), 'child must not regain ask_owner');
        assert.ok(!childTools.includes('memory_write'), 'child must not regain memory_write');
        assert.ok(!childTools.includes(RETIRED_PLAN_TOOL), 'child must not include retired plan_ready');

        assert.ok(
          !agentSnap?.instructions?.includes(LEGACY_PLANNING_CHILD_INSTRUCTION),
          'obsolete Plan Mode instruction must be replaced',
        );
        const restored = cap.ctx.use('task').listTasks(convId).find(row => row.taskName === 'planner_child')!;
        assert.equal(restored.workingDir, await realpath(projectDir));
        assert.equal(restored.promoted, false);
        assert.equal(
          agentSnap?.instructions,
          cap.ctx.use('task').buildChildInstructions(restored),
          'the project-aware child instructions must be regenerated',
        );
        await core.conversations.submit(submitOf(convId, 'FOLLOWUP_PLANNER_CHILD'));
        await settled(core, convId);
        await until(
          () => cap.ctx.use('task').listTasks(convId).some(
            t => t.taskName === 'planner_child' && t.turnCount >= 2 && t.status === 'completed',
          ),
          'followup_task on migrated planning child did not complete',
        );

        assert.ok(childFollowupBodies.length >= 1, 'child followup must invoke model');
        const offeredToChild = toolsOf(childFollowupBodies[0]!);
        assert.ok(offeredToChild.includes('write'), 'followup child model request must offer write');
        assert.ok(offeredToChild.includes('edit'), 'followup child model request must offer edit');
        assert.ok(offeredToChild.includes('bash'), 'followup child model request must offer bash');
        assert.ok(!offeredToChild.includes('spawn_agent'), 'followup child must not be offered spawn_agent');
        assert.ok(!offeredToChild.includes('ask_owner'), 'followup child must not be offered ask_owner');
        assert.ok(!offeredToChild.includes('memory_write'), 'followup child must not be offered memory_write');

        const childSystem = childFollowupBodies[0]!.messages
          .filter(m => m.role === 'system')
          .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .join('\n');
        assert.equal(childSystem.includes('Plan Mode'), false, 'followup system prompt must not contain Plan Mode');

        const written = await readFile(join(projectDir, 'restored.txt'), 'utf8');
        assert.equal(written, 'PLANNING_CHILD_RESTORED');
      } finally {
        await core.close();
      }
    }

    // Phase 3: second reopen verifies idempotency.
    {
      const cap = captureContext();
      const core = await openCore(root, { extra: [cap.mod] });
      try {
        await cap.ctx.use('conversations').recovered();
        const agentSnap = await cap.ctx.harness().snapshot(AgentDoc, childNativeId, context);
        assert.ok(Array.isArray(agentSnap?.tools) && agentSnap.tools.includes('write'));
        assert.equal(agentSnap?.instructions?.includes('Plan Mode'), false);
      } finally {
        await core.close();
      }
    }
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
