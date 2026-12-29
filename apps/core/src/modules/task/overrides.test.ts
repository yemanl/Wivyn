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

test('model and reasoning_effort overrides allow only configured subagent slots and reject unconfigured names', async t => {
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
            {
              id: 'sp-slot',
              name: 'spawn_agent',
              arguments: { agent_type: 'explorer', message: 'MODEL_SLOT_EXPLORER' },
            },
            {
              id: 'sp-explicit',
              name: 'spawn_agent',
              arguments: {
                agent_type: 'worker',
                model: 'subagentWorker',
                reasoning_effort: 'high',
                message: 'MODEL_EXPLICIT_OVERRIDE',
              },
            },
            {
              id: 'sp-bad',
              name: 'spawn_agent',
              arguments: { agent_type: 'explorer', model: 'main-model', message: 'SHOULD_NOT_RUN' },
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
        { id: 'custom-explorer-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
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
      subagentExplorer: 'custom-explorer-model',
      subagentWorker: 'other/custom-worker',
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

  assert.equal(
    observedModels.explorerSlot,
    'custom-explorer-model',
    'explorer role uses configured subagentExplorer slot',
  );
  assert.equal(observedModels.explicit, 'other/custom-worker', 'explicit configured slot override works');
  assert.match(unconfiguredError, /not configured/i);
  const workerRow = ctx
    .use('task')
    .listTasks(convId)
    .find(r => r.prompt === 'MODEL_EXPLICIT_OVERRIDE');
  assert.equal(workerRow?.modelId, 'other/custom-worker');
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
  const mutations = new Map<string, number[]>();
  const mounts = new Map<string, string>();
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
    if (prompt === 'RUN_LFS_MERGE') {
      if (tools.length === 0) {
        response.end(
          toolCalls(
            {
              id: 'sp-top',
              name: 'spawn_agent',
              arguments: { agent_type: 'worker', message: 'LFS_WORKER_TOP' },
            },
            {
              id: 'sp-bot',
              name: 'spawn_agent',
              arguments: { agent_type: 'worker', message: 'LFS_WORKER_BOTTOM' },
            },
            {
              id: 'sp-dry',
              name: 'spawn_agent',
              arguments: { agent_type: 'worker', mode: 'dry_run', message: 'LFS_DRY_RUN' },
            },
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
      message: 'RUN_LFS_MERGE',
    }),
  );
  await settled(core, convId);

  assert.equal(mounts.size, 3);
  assert.equal(mutations.size, 3);
  for (const [i, key] of ['w-top', 'w-bot', 'w-dry'].entries()) {
    const row = ctx.use('task').getTask(convId, spawnedIds[i]!)!;
    assert.deepEqual(mutations.get(key), [row.childNativeId]);
    assert.notEqual(row.childNativeId, (await ctx.harness().root(BACKGROUND_CONTEXT)).id);
    await assert.rejects(lstat(mounts.get(row.id)!), { code: 'ENOENT' });
  }
  assert.equal(
    await readFile(join(project, 'shared.txt'), 'utf8'),
    'LINE_ONE\nline2\nline3\nline4\nLINE_FIVE\n',
  );
  assert.ok(stagedBranch, 'dry_run must produce a staged branch');
  assert.equal(await readFile(join(project, 'staged.txt'), 'utf8'), 'staged-only\n');
  for (const id of spawnedIds) {
    const rec = ctx.use('task').getTask(convId, id);
    assert.equal(rec?.status, 'shutdown');
    assert.equal(rec?.cleanupPending, false);
    assert.equal(rec?.workspaceMountPath, null);
  }
});

test('explicit and role slots use any available configured model and reject unknown or unavailable models', () => {
  for (const modelId of ['custom-explorer-model', 'other/custom-worker', 'worker-pro']) {
    const ctx = {
      has: () => true,
      use: () => ({
        slotModel: (slot: string) =>
          slot === 'subagentWorker' ? { provider: 'gateway', modelId } : undefined,
        thinkingFor: () => 'off',
      }),
    } as unknown as ModuleContext;
    const base = { role: 'worker' as const, parentThinking: undefined, parentModel: undefined };
    for (const requestedModel of [undefined, 'subagentWorker']) {
      const result = resolveSubagentModelAndThinking(ctx, { ...base, requestedModel });
      assert.equal(result.ok, true);
      if (result.ok) assert.deepEqual(result.model, { provider: 'gateway', modelId });
    }
    for (const requestedModel of [modelId, 'unknown-model', 'subagentDefault']) {
      const result = resolveSubagentModelAndThinking(ctx, { ...base, requestedModel });
      assert.equal(result.ok, false);
    }
    const parentModel = { provider: 'gateway', modelId: 'main-model' };
    const inherited = resolveSubagentModelAndThinking(ctx, {
      ...base,
      role: 'explorer',
      parentModel,
    });
    assert.equal(inherited.ok, true);
    if (inherited.ok) assert.deepEqual(inherited.model, parentModel);
  }
});
