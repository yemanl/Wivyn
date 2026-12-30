import { resolveSubagentModelAndThinking } from './schemas.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import {
  BACKGROUND_CONTEXT,
  defineModule,
  type ModuleContext,
  type ModuleTool,
} from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { resolveLayerFSBinaries } from './layerfs.js';

type Body = {
  model?: string;
  reasoning_effort?: string;
  messages: { role: string; content: unknown; tool_calls?: unknown[] }[];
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

test('model override precedence (explicit > subagentDefault > parent), any configured model accepted, unknown fails loudly, and target default thinking used on switch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const observedModels: Record<string, string | undefined> = {};
  const observedEfforts: Record<string, string | undefined> = {};
  let unknownModelError = '';

  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body);
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      response.end(streamed('Ack'));
      return;
    }
    if (prompt.includes('MODEL_DEFAULT_SLOT')) {
      observedModels.defaultSlot = body.model;
      observedEfforts.defaultSlot = body.reasoning_effort;
      response.end(streamed('Subagent default slot OK'));
      return;
    }
    if (prompt.includes('MODEL_EXPLICIT_DEFAULT_THINKING')) {
      observedModels.explicitDefaultThink = body.model;
      observedEfforts.explicitDefaultThink = body.reasoning_effort;
      response.end(streamed('Explicit model with target default thinking OK'));
      return;
    }
    if (prompt.includes('MODEL_EXPLICIT_WITH_EFFORT')) {
      observedModels.explicitWithEffort = body.model;
      observedEfforts.explicitWithEffort = body.reasoning_effort;
      response.end(streamed('Explicit model + effort OK'));
      return;
    }
    if (prompt.includes('TEST_MODELS')) {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-slot',
              name: 'spawn_agent',
              arguments: { task_name: 'slot_child', message: 'MODEL_DEFAULT_SLOT' },
            },
            {
              id: 'sp-explicit-switch',
              name: 'spawn_agent',
              arguments: {
                task_name: 'switch_child',
                model: 'other/custom-worker',
                message: 'MODEL_EXPLICIT_DEFAULT_THINKING',
              },
            },
            {
              id: 'sp-explicit-effort',
              name: 'spawn_agent',
              arguments: {
                task_name: 'effort_child',
                model: 'other/custom-worker',
                reasoning_effort: 'high',
                message: 'MODEL_EXPLICIT_WITH_EFFORT',
              },
            },
            {
              id: 'sp-bad',
              name: 'spawn_agent',
              arguments: { task_name: 'bad_child', model: 'unconfigured-ghost-model', message: 'SHOULD_NOT_RUN' },
            },
          ),
        );
        return;
      }
      if (tools.length === 4) {
        unknownModelError = tools[3]!.content;
        response.end(toolCalls({ id: 'w-1', name: 'wait_agent', arguments: {} }));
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
    extra: [
      defineModule(c => {
        ctx = c;
        return { name: 'capture-models' };
      }),
    ],
  });
  t.after(() => core.close());

  await core.models.save({
    gateway: {
      name: 'TestGateway',
      baseUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: 'test-key',
      models: [
        { id: 'main-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
        { id: 'custom-subagent-default', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
        {
          id: 'other/custom-worker',
          contextWindow: 128_000,
          maxTokens: 8_192,
          reasoning: true,
          thinkingLevels: ['low', 'medium', 'high'],
          images: false,
        },
      ],
    },
    defaultModel: 'main-model',
    compaction: { enabled: true, thresholdPercent: 85 },
    slots: {
      subagentDefault: 'custom-subagent-default',
    },
  });

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'TEST_MODELS',
    }),
  );
  await settled(core, convId);
  // Wait for all 3 valid spawned children to settle.
  await new Promise(resolve => setTimeout(resolve, 100));
  await settled(core, convId);

  assert.equal(
    observedModels.defaultSlot,
    'custom-subagent-default',
    'omitted model uses configured subagentDefault slot over parent model',
  );
  assert.equal(
    observedModels.explicitDefaultThink,
    'other/custom-worker',
    'explicit configured model overrides subagentDefault',
  );
  assert.equal(
    observedModels.explicitWithEffort,
    'other/custom-worker',
    'explicit model + reasoning_effort works',
  );
  assert.match(unknownModelError, /not configured|unavailable/i);

  const switchRow = ctx
    .use('task')
    .listTasks(convId)
    .find(r => r.taskName === 'switch_child');
  assert.equal(switchRow?.modelId, 'other/custom-worker');
  assert.equal(
    switchRow?.reasoningEffort,
    'medium',
    'switching models without explicit reasoning_effort uses target model default thinking level',
  );

  const effortRow = ctx
    .use('task')
    .listTasks(convId)
    .find(r => r.taskName === 'effort_child');
  assert.equal(effortRow?.modelId, 'other/custom-worker');
  assert.equal(effortRow?.reasoningEffort, 'high');
});

test('LayerFS opt-in dry_run stages branch for agent_branch and cleans up mounts on stopTask', async t => {
  try {
    await resolveLayerFSBinaries();
  } catch (err) {
    t.skip(`LayerFS binaries unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'wivyn-m12-layerfs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'shared.txt'), 'line1\nline2\nline3\nline4\nline5\n');

  let stagedBranch = '';
  const mutations = new Map<string, number[]>();
  const mounts = new Map<string, string>();
  const server = await gateway((body: Body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const prompt = lastUserText(body).trim();
    const tools = toolMsgsSinceLastUser(body);

    if (prompt.includes('Message Type: FINAL_ANSWER')) {
      const match = /staged on branch `([^`]+)`/.exec(prompt);
      if (match?.[1]) stagedBranch = match[1];
      if (stagedBranch && tools.length === 0) {
        response.end(
          toolCalls({
            id: 'br-apply',
            name: 'agent_branch',
            arguments: { action: 'apply', branch: stagedBranch },
          }),
        );
        return;
      }
      response.end(streamed('All LayerFS workflows verified.'));
      return;
    }
    if (prompt.includes('LFS_DRY_RUN')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'w-dry',
            name: 'write',
            arguments: { path: 'staged.txt', content: 'staged-only\n' },
          }),
        );
        return;
      }
      response.end(streamed('Dry run staged.'));
      return;
    }
    if (prompt.includes('RUN_LFS_DRY_RUN')) {
      if (tools.length === 0) {
        response.end(
          toolCalls({
            id: 'sp-dry',
            name: 'spawn_agent',
            arguments: { task_name: 'dry_worker', mode: 'dry_run', message: 'LFS_DRY_RUN' },
          }),
        );
        return;
      }
      if (tools.length === 1) {
        response.end(toolCalls({ id: 'wt-dry', name: 'wait_agent', arguments: {} }));
        return;
      }
      response.end(streamed('All LayerFS workflows verified.'));
      return;
    }
    response.end(streamed('Ack'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [
      defineModule(c => {
        ctx = c;
        return {
          name: 'capture-lfs-test',
          wraps: [
            {
              all: true,
              wrap: (tool: ModuleTool): ModuleTool => ({
                ...tool,
                async execute(args, call, callCtx) {
                  if (tool.name === 'write' || tool.name === 'edit') {
                    const executions = mutations.get(call.callId) ?? [];
                    executions.push(call.conversationId);
                    mutations.set(call.callId, executions);
                  }
                  return tool.execute(args, call, callCtx);
                },
              }),
            },
          ],
        };
      }),
    ],
  });
  t.after(() => core.close());

  const convId = await core.root();
  ctx.use('task').onDispatch(row => {
    if (row.workspaceMountPath) mounts.set(row.id, row.workspaceMountPath);
  });
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'RUN_LFS_DRY_RUN',
    }),
  );
  await settled(core, convId);

  const row = ctx.use('task').listTasks(convId).find(r => r.taskName === 'dry_worker')!;
  assert.equal(mounts.size, 1);
  assert.deepEqual(mutations.get('w-dry'), [row.childNativeId]);
  assert.notEqual(row.childNativeId, (await ctx.harness().root(BACKGROUND_CONTEXT)).id);
  assert.ok(stagedBranch, 'dry_run must produce a staged branch');
  assert.equal(await readFile(join(project, 'staged.txt'), 'utf8'), 'staged-only\n');
  const stopped = await ctx.use('task').stopTask(convId, row.id);
  assert.equal(stopped?.status, 'shutdown');
  assert.equal(stopped?.cleanupPending, false);
  assert.equal(stopped?.workspaceMountPath, null);
  await assert.rejects(lstat(mounts.get(row.id)!), { code: 'ENOENT' });
});

test('explicit and subagentDefault slot use any available configured model and reject unknown or unavailable models', () => {
  for (const modelId of ['custom-model-a', 'other/custom-worker', 'worker-pro']) {
    const ctx = {
      has: () => true,
      use: () => ({
        resolveConfiguredModel: (id: string) =>
          id === modelId ? { provider: 'gateway', modelId } : undefined,
        slotModel: (slot: string) =>
          slot === 'subagentDefault' ? { provider: 'gateway', modelId: 'slot-default-model' } : undefined,
        thinkingFor: (_model: unknown, preferred?: string) => preferred ?? 'medium',
        modelMetadata: () => ({ api: 'openai-completions' }),
      }),
    } as unknown as ModuleContext;
    const base = { parentThinking: 'low', parentModel: { provider: 'gateway', modelId: 'main-model' } };

    // 1. Explicit model overrides subagentDefault and uses target model default thinking when switching.
    const explicit = resolveSubagentModelAndThinking(ctx, { ...base, requestedModel: modelId });
    assert.equal(explicit.ok, true);
    if (explicit.ok) {
      assert.deepEqual(explicit.model, { provider: 'gateway', modelId });
      assert.equal(explicit.thinking, 'medium');
    }

    // 2. Unknown explicit model fails loudly (never falls back silently).
    const bad = resolveSubagentModelAndThinking(ctx, { ...base, requestedModel: 'unknown-model' });
    assert.equal(bad.ok, false);

    // 3. Omitted explicit model falls back to configured subagentDefault slot.
    const fromSlot = resolveSubagentModelAndThinking(ctx, base);
    assert.equal(fromSlot.ok, true);
    if (fromSlot.ok) {
      assert.deepEqual(fromSlot.model, { provider: 'gateway', modelId: 'slot-default-model' });
    }

    // 4. When subagentDefault is unset, inherits parent model and parent thinking level.
    const noSlotCtx = {
      has: () => true,
      use: () => ({
        resolveConfiguredModel: () => undefined,
        slotModel: () => undefined,
        thinkingFor: (_model: unknown, preferred?: string) => preferred ?? 'off',
        modelMetadata: () => ({ api: 'openai-completions' }),
      }),
    } as unknown as ModuleContext;
    const inherited = resolveSubagentModelAndThinking(noSlotCtx, base);
    assert.equal(inherited.ok, true);
    if (inherited.ok) {
      assert.deepEqual(inherited.model, base.parentModel);
      assert.equal(inherited.thinking, 'low');
    }
  }
});
