import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import type { ConversationId, ToolExecutionApi } from '@earendil-works/pi-durable';
import { SubmissionSchema } from '@wivyn/protocol';
import type { ModuleTool } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed } from '../../testing/core.js';
import {
  FileConcurrencyTracker,
  wrapFileWriteWithStaleCheck,
  wrapReadWithSnapshot,
} from './file-concurrency.js';
import { wrapReadTool } from './read-format.js';

function makeApi(conversationId: number, cwd: string): ToolExecutionApi {
  return {
    conversationId: conversationId as ConversationId,
    env: new NodeExecutionEnv({ cwd }),
  } as unknown as ToolExecutionApi;
}

function firstText(result: Awaited<ReturnType<ModuleTool['execute']>>): string {
  if (result.kind === 'sleep' || result.kind === 'wait') return '';
  return (result.output ?? [])
    .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
    .map(part => part.text)
    .join('\n');
}

function toolTurn(
  response: import('node:http').ServerResponse,
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>,
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i]!;
    response.write(
      chunk(
        {
          tool_calls: [
            {
              index: i,
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        },
        null,
      ),
    );
  }
  response.write(chunk({}, 'tool_calls'));
  response.end('data: [DONE]\n\n');
}

test('file concurrency guard detects external edits and deletions, handles canonical aliases, and allows new files and sequential edits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-stale-read-unit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const aliasDir = join(root, 'project-link');
  await mkdir(project, { recursive: true });
  await symlink(project, aliasDir);

  const filePath = join(project, 'app.ts');
  await writeFile(filePath, 'export const v = 1;\n', 'utf8');

  const tracker = new FileConcurrencyTracker();
  const rawTools = createCodingTools().tools ?? [];
  const readTool = wrapReadWithSnapshot(
    wrapReadTool({ ...rawTools.find(item => item.name === 'read')!, effect: 'none' }),
    tracker,
  );
  const editTool = wrapFileWriteWithStaleCheck(
    { ...rawTools.find(item => item.name === 'edit')!, effect: 'files' },
    tracker,
  );
  const writeTool = wrapFileWriteWithStaleCheck(
    { ...rawTools.find(item => item.name === 'write')!, effect: 'files' },
    tracker,
  );

  const apiA = makeApi(1, project);
  const apiB = makeApi(2, project);

  // 1. Brand-new file creation via `write` works and enables sequential edits by the same conversation.
  const created = await writeTool.execute(
    { path: 'fresh.ts', content: 'export const x = 1;\n' },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.equal(created.kind === 'sleep' || created.kind === 'wait' ? true : Boolean(created.isError), false);

  const seqEdit = await editTool.execute(
    { path: './fresh.ts', edits: [{ oldText: 'x = 1', newText: 'x = 2' }] },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.equal(seqEdit.kind === 'sleep' || seqEdit.kind === 'wait' ? true : Boolean(seqEdit.isError), false);
  assert.equal(await readFile(join(project, 'fresh.ts'), 'utf8'), 'export const x = 2;\n');

  // 2. Both conversations read `app.ts` (even via a symlinked directory path).
  const readA = await readTool.execute({ path: 'app.ts' }, apiA, BACKGROUND_CONTEXT);
  const readB = await readTool.execute({ path: join(aliasDir, 'app.ts') }, apiB, BACKGROUND_CONTEXT);
  assert.match(firstText(readA), /1\| export const v = 1;/);
  assert.match(firstText(readB), /1\| export const v = 1;/);

  // 3. Conversation A edits `app.ts` twice sequentially (same-ms same-size edit succeeds for A).
  const editA1 = await editTool.execute(
    { path: 'app.ts', edits: [{ oldText: 'v = 1', newText: 'v = 2' }] },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.equal(editA1.kind === 'sleep' || editA1.kind === 'wait' ? true : Boolean(editA1.isError), false);

  const editA2 = await editTool.execute(
    { path: 'app.ts', edits: [{ oldText: 'v = 2', newText: 'v = 3' }] },
    apiA,
    BACKGROUND_CONTEXT,
  );
  assert.equal(editA2.kind === 'sleep' || editA2.kind === 'wait' ? true : Boolean(editA2.isError), false);
  assert.equal(await readFile(filePath, 'utf8'), 'export const v = 3;\n');

  // 4. Conversation B attempts `edit` and `write` without re-reading -> both rejected as stale_read!
  const staleEditB = await editTool.execute(
    { path: 'app.ts', edits: [{ oldText: 'v = 3', newText: 'v = 9' }] },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.ok(staleEditB.kind !== 'sleep' && staleEditB.kind !== 'wait');
  assert.equal(staleEditB.isError, true);
  assert.equal((staleEditB.details as { code?: string })?.code, 'stale_read');
  assert.match(firstText(staleEditB), /Stale read conflict/i);
  assert.match(firstText(staleEditB), /read/i);

  const staleWriteB = await writeTool.execute(
    { path: 'app.ts', content: 'export const v = 999;\n' },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.ok(staleWriteB.kind !== 'sleep' && staleWriteB.kind !== 'wait');
  assert.equal(staleWriteB.isError, true);
  assert.equal((staleWriteB.details as { code?: string })?.code, 'stale_read');
  assert.equal(await readFile(filePath, 'utf8'), 'export const v = 3;\n', 'disk must remain untouched on stale conflict');

  // 5. After re-reading, Conversation B's edit succeeds.
  const reReadB = await readTool.execute({ path: 'app.ts' }, apiB, BACKGROUND_CONTEXT);
  assert.match(firstText(reReadB), /1\| export const v = 3;/);
  const retryEditB = await editTool.execute(
    { path: 'app.ts', edits: [{ oldText: 'v = 3', newText: 'v = 4' }] },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.equal(retryEditB.kind === 'sleep' || retryEditB.kind === 'wait' ? true : Boolean(retryEditB.isError), false);
  assert.equal(await readFile(filePath, 'utf8'), 'export const v = 4;\n');

  // 6. External same-size overwrite (even within the same millisecond) triggers stale_read on Conversation B.
  await writeFile(filePath, 'export const v = 5;\n', 'utf8');
  const staleAfterExternal = await writeTool.execute(
    { path: 'app.ts', content: 'export const v = 6;\n' },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.ok(staleAfterExternal.kind !== 'sleep' && staleAfterExternal.kind !== 'wait');
  assert.equal(staleAfterExternal.isError, true);
  assert.equal((staleAfterExternal.details as { code?: string })?.code, 'stale_read');
  assert.equal(await readFile(filePath, 'utf8'), 'export const v = 5;\n');

  // 7. External deletion triggers stale_read; observing ENOENT via `read` clears snapshot so `write` can recreate.
  await unlink(filePath);
  const staleDeleted = await writeTool.execute(
    { path: 'app.ts', content: 'export const v = 7;\n' },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.ok(staleDeleted.kind !== 'sleep' && staleDeleted.kind !== 'wait');
  assert.equal(staleDeleted.isError, true);
  assert.equal((staleDeleted.details as { reason?: string })?.reason, 'deleted');

  await assert.rejects(() => readTool.execute({ path: 'app.ts' }, apiB, BACKGROUND_CONTEXT));
  const recreated = await writeTool.execute(
    { path: 'app.ts', content: 'export const v = 7;\n' },
    apiB,
    BACKGROUND_CONTEXT,
  );
  assert.equal(recreated.kind === 'sleep' || recreated.kind === 'wait' ? true : Boolean(recreated.isError), false);
  assert.equal(await readFile(filePath, 'utf8'), 'export const v = 7;\n');
});

test('shared-workspace sibling subagents hit stale-read conflict instead of silently overwriting each other', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-stale-read-subagents-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  const sharedFile = join(project, 'shared.ts');
  await writeFile(sharedFile, 'export const a = 0;\nexport const b = 0;\n', 'utf8');

  let releaseWorkerAEdit!: () => void;
  const workerBReadDone = new Promise<void>(resolve => {
    releaseWorkerAEdit = resolve;
  });
  let releaseWorkerBEdit!: () => void;
  const workerAEditDone = new Promise<void>(resolve => {
    releaseWorkerBEdit = resolve;
  });

  let workerAStep = 0;
  let workerBStep = 0;
  let workerBSawStaleConflict = false;
  let rootStep = 0;

  const server = await gateway(async (body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }> };
    const messages = req.messages ?? [];
    const text = JSON.stringify(messages);
    const toolTexts = messages
      .filter(m => m.role === 'tool')
      .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));

    const isChild = text.includes('Message Type: NEW_TASK');

    if (isChild && text.includes('TASK_WORKER_A')) {
      workerAStep += 1;
      if (workerAStep === 1) {
        toolTurn(response, [{ id: 'a-read', name: 'read', arguments: { path: 'shared.ts' } }]);
        return;
      }
      if (workerAStep === 2) {
        // Wait until worker_b has also read the initial v0 snapshot so both hold the same base!
        await workerBReadDone;
        toolTurn(response, [
          {
            id: 'a-edit',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.ts\n@@\n-export const a = 0;\n+export const a = 1;\n*** End Patch',
            },
          },
        ]);
        return;
      }
      releaseWorkerBEdit();
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Worker A updated a = 1.'));
      return;
    }

    if (isChild && text.includes('TASK_WORKER_B')) {
      workerBStep += 1;
      if (workerBStep === 1) {
        toolTurn(response, [{ id: 'b-read-1', name: 'read', arguments: { path: 'shared.ts' } }]);
        return;
      }
      if (workerBStep === 2) {
        releaseWorkerAEdit();
        await workerAEditDone;
        // Attempt blind patch with stale snapshot (would clobber worker_a's `a = 1` if unguarded!).
        toolTurn(response, [
          {
            id: 'b-write-stale',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.ts\n@@\n-export const b = 0;\n+export const b = 2;\n*** End Patch',
            },
          },
        ]);
        return;
      }
      if (workerBStep === 3) {
        if (toolTexts.some(t => t.includes('Stale read conflict'))) {
          workerBSawStaleConflict = true;
        }
        // Re-read latest disk contents (preserving worker_a's `a = 1`) before editing `b = 2`.
        toolTurn(response, [{ id: 'b-read-2', name: 'read', arguments: { path: 'shared.ts' } }]);
        return;
      }
      if (workerBStep === 4) {
        toolTurn(response, [
          {
            id: 'b-edit-fresh',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.ts\n@@\n-export const b = 0;\n+export const b = 2;\n*** End Patch',
            },
          },
        ]);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Worker B re-read and updated b = 2 without clobbering a = 1.'));
      return;
    }

    // Root conversation spawns both sibling subagents in parallel and waits for them.
    rootStep += 1;
    if (rootStep === 1) {
      toolTurn(response, [
        { id: 'spawn-a', name: 'spawn_agent', arguments: { task_name: 'worker_a', message: 'TASK_WORKER_A' } },
        { id: 'spawn-b', name: 'spawn_agent', arguments: { task_name: 'worker_b', message: 'TASK_WORKER_B' } },
      ]);
      return;
    }
    if (rootStep === 2 || rootStep === 3) {
      toolTurn(response, [{ id: `wait-${rootStep}`, name: 'wait_agent', arguments: {} }]);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Both workers completed cleanly.'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'Coordinate worker_a and worker_b on shared.ts',
      }),
    );
    await settled(core, convId);

    assert.equal(workerBSawStaleConflict, true, 'sibling worker_b must receive stale-read conflict');
    assert.equal(
      await readFile(sharedFile, 'utf8'),
      'export const a = 1;\nexport const b = 2;\n',
      'both sibling edits must be preserved without lost updates',
    );
  } finally {
    releaseWorkerAEdit();
    releaseWorkerBEdit();
    await core.close();
    await server.close();
  }
});
