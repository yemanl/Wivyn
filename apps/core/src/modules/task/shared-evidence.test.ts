import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, gateway, openCore, settled, streamed, until } from '../../testing/core.js';
import { TurnEvidenceDoc } from '../conversations/evidence.js';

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

test('Chunk 1 (2.5): shared completion evidence captures direct edit, nested codemode edit, unknown shell effect, verification invalidation, re-verification, joined attribution, legacy evidence reopen, and rewind', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-shared-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  const targetFile = join(project, 'app.mjs');
  const codemodeFile = join(project, 'helper.mjs');
  await writeFile(targetFile, 'export const version = 1;\n', 'utf8');
  await writeFile(codemodeFile, 'export const helper = 1;\n', 'utf8');
  await writeFile(join(project, 'check.mjs'), 'process.exit(0);\n', 'utf8');

  let parentStep = 0;
  let childStep = 0;

  const server = await gateway((body, response) => {
    const req = body as { messages?: Array<{ role: string; content?: unknown }> };
    const text = JSON.stringify(req.messages ?? []);
    const isChild = text.includes('Message Type: NEW_TASK');

    if (isChild) {
      childStep += 1;
      if (childStep === 1) {
        // Direct apply_patch + nested codemode apply_patch in shared workspace
        toolTurn(response, [
          {
            id: 'c-edit-1',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: app.mjs\n@@\n-export const version = 1;\n+export const version = 2;\n*** End Patch',
            },
          },
          {
            id: 'c-cm-1',
            name: 'codemode',
            arguments: {
              code: 'await tools.apply_patch({ patch: "*** Begin Patch\\n*** Update File: helper.mjs\\n@@\\n-export const helper = 1;\\n+export const helper = 2;\\n*** End Patch" }); return "ok";',
            },
          },
        ]);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.end(streamed('Updated app.mjs and helper.mjs in shared workspace.'));
      return;
    }

    parentStep += 1;
    if (parentStep === 1) {
      // Parent runs passing verification FIRST, then spawns child that mutates files AFTER verification!
      toolTurn(response, [
        { id: 'p-check-1', name: 'bash', arguments: { command: 'node check.mjs' } },
      ]);
      return;
    }
    if (parentStep === 2) {
      toolTurn(response, [
        {
          id: 'p-spawn-1',
          name: 'spawn_agent',
          arguments: { task_name: 'shared_writer', message: 'Update app.mjs and helper.mjs.' },
        },
      ]);
      return;
    }
    if (parentStep === 3) {
      toolTurn(response, [{ id: 'p-wait-1', name: 'wait_agent', arguments: {} }]);
      return;
    }
    if (parentStep === 4) {
      // The parent voluntarily checks the current workspace before answering.
      toolTurn(response, [
        { id: 'p-check-2', name: 'bash', arguments: { command: 'node check.mjs' } },
      ]);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Re-verified after shared child edits; all checks pass.'));
  });
  t.after(() => server.close());

  let ctx1!: ModuleContext;
  let core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx1 = c; return { name: 'cap-shared-ev-1' }; })],
  });
  const convId = await core.root();
  await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

  const turn1ReqId = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: turn1ReqId,
      message: 'Fix app.mjs and helper.mjs and verify with node check.mjs.',
    }),
  );

  const snap1 = await settled(core, convId);
  const turn1 = snap1.turns.find(turn => turn.requestId === turn1ReqId);
  assert.equal(turn1?.status, 'answered');
  assert.equal(parentStep, 5);

  assert.equal(await readFile(targetFile, 'utf8'), 'export const version = 2;\n');
  assert.equal(await readFile(codemodeFile, 'utf8'), 'export const helper = 2;\n');

  const sharedChanges = ctx1.use('task').listSharedFileChangesByRequest(convId, turn1ReqId);
  const paths = sharedChanges.map(c => c.filePath);
  assert.ok(paths.some(p => p.endsWith('app.mjs')), 'direct child write must be tracked');
  assert.ok(paths.some(p => p.endsWith('helper.mjs')), 'nested codemode child write must be tracked');

  const evidence1 = await ctx1.use('conversations').completionEvidence(convId, turn1ReqId);
  assert.ok(evidence1);
  assert.deepEqual(evidence1.gaps, []);
  assert.equal(evidence1.continuationCount, 0);
  assert.equal(evidence1.staleVerification, false);
  assert.deepEqual(evidence1.verifications.map(run => run.callId), ['p-check-1', 'p-check-2']);
  assert.ok(evidence1.filesEdited.some(e => e.path.endsWith('app.mjs') && e.viaSubagent));
  assert.ok(evidence1.filesEdited.some(e => e.path.endsWith('helper.mjs') && e.viaSubagent));

  // Verify unknown shell effects (beginSharedShellObservation) record empty-path effect and invalidate verification.
  const childTask = ctx1.use('task').listTasks(convId)[0]!;
  assert.ok(childTask.childNativeId);
  const finishObs = ctx1.use('task').beginSharedShellObservation(childTask.childNativeId as never, 'bash');
  assert.ok(finishObs);
  await finishObs();
  const afterShell = ctx1.use('task').listSharedFileChangesByRequest(convId, turn1ReqId);
  assert.ok(afterShell.some(c => c.filePath === '' && c.toolName === 'bash'));

  // Verify joined follow-up submission attribution returns the same turn's shared changes for a joined parent request.
  const joinedParentReqId = randomUUID();
  const tasksDb = new DatabaseSync(join(root, 'data', 'modules', 'task', 'tasks.sqlite'));
  tasksDb
    .prepare(
      `INSERT INTO subagent_submissions (
        agent_id, submission_id, parent_request_id, message, kind, status, turn_number, pi_submitted, created_at
      ) VALUES (?, ?, ?, 'Joined follow-up', 'follow_up', 'completed', ?, 1, ?)`,
    )
    .run(childTask.id, randomUUID(), joinedParentReqId, childTask.turnCount, Date.now());
  tasksDb.close();
  const joinedChanges = ctx1.use('task').listSharedFileChangesByRequest(convId, joinedParentReqId);
  assert.ok(joinedChanges.some(c => c.filePath.endsWith('app.mjs')), 'joined follow-up must see shared turn changes');

  // Verify persisted TurnEvidenceDoc containing removed legacy fields (`subagentConflicts`, `agent_branch`)
  // remains readable across reopen.
  const convHandle = await ctx1.use('conversations').resolve(convId);
  const legacyReqId = randomUUID();
  await convHandle.commit(async tx => {
    const doc = await tx.doc(TurnEvidenceDoc, convHandle.id);
    doc.turns.push({
      requestId: legacyReqId,
      lastAnswerEntryId: null,
      filesEdited: [
        {
          path: 'legacy.ts',
          displayPath: 'legacy.ts',
          toolName: 'agent_branch' as never,
          callId: 'legacy-call',
          entryId: 1,
          timestamp: 1000,
          viaSubagent: true,
        },
      ],
      verifications: [],
      staleVerification: false,
      sourcesRead: [],
      unresolvedAsks: [],
      subagentConflicts: [{ callId: 'legacy-call', entryId: 1, conflictFiles: ['legacy.ts'] }],
      continuationCount: 0,
      lastFingerprint: null,
      gaps: [],
      updatedAt: 1000,
    } as never);
  }, BACKGROUND_CONTEXT);

  // Verify rewind restores files modified by the shared-workspace subagent!
  const preview = await core.rewind.preview({ conversationId: convId, requestId: turn1ReqId });
  assert.ok(
    preview.files.some(f => f.path.endsWith('app.mjs')) &&
      preview.files.some(f => f.path.endsWith('helper.mjs')),
    'rewind preview must see shared-workspace subagent edits',
  );
  await core.rewind.apply({
    operationId: randomUUID(),
    conversationId: convId,
    requestId: turn1ReqId,
    previewToken: preview.previewToken,
    mode: 'conversation_and_files',
  });
  assert.equal(await readFile(targetFile, 'utf8'), 'export const version = 1;\n');
  assert.equal(await readFile(codemodeFile, 'utf8'), 'export const helper = 1;\n');

  await core.close();

  // Reopen Core and verify persisted legacy evidence + shared changes survive cleanly.
  let ctx2!: ModuleContext;
  core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(c => { ctx2 = c; return { name: 'cap-shared-ev-2' }; })],
  });
  t.after(() => core.close());
  await until(() => ctx2.use('task').listSharedFileChangesByRequest(convId, turn1ReqId).length > 0, 'changes persisted');
  const reopenedHandle = await ctx2.use('conversations').resolve(convId);
  const reopenedEvidenceDoc = await ctx2.harness().snapshot(TurnEvidenceDoc, reopenedHandle.id, BACKGROUND_CONTEXT);
  const reopenedLegacy = reopenedEvidenceDoc?.turns.find(turn => turn.requestId === legacyReqId);
  assert.ok(reopenedLegacy, 'persisted evidence containing removed legacy fields must remain readable');
  assert.equal(reopenedLegacy.filesEdited[0]?.path, 'legacy.ts');
  const reopenedTurn1 = await ctx2.use('conversations').completionEvidence(convId, turn1ReqId);
  assert.ok(reopenedTurn1, 'turn1 completion evidence must remain readable after reopen');
});
