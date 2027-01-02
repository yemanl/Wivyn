import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  changes,
  conversations,
  createClient,
  errorCode,
  models,
  rewind,
  SubmissionSchema,
  todo,
} from '@wivyn/protocol';
import { openRuntime } from '../../runtime/runtime.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { BUILT_IN_MODULE_NAMES, builtInModules } from '../index.js';
import { type RewindFaultPoint, rewindModule } from './index.js';

type Body = { messages: { role: string; content: unknown }[] };

test('rewind detects A0->A1->A2->external E conflicts via post-state, enforces previewToken/conflictDecisions, restores 0755 mode, restores files written after a shell command, and preserves pre-turn-1 model/thinking/project and Todo state', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-'));
  const projectA = await realpath(await mkdtemp(join(root, 'proj-a-')));
  const projectB = await realpath(await mkdtemp(join(root, 'proj-b-')));

  const appFile = join(projectA, 'app.ts');
  const scriptFile = join(projectA, 'build.sh');
  const createdFile = join(projectA, 'added.txt');
  const taintedFile = join(projectA, 'tainted.txt');

  await writeFile(appFile, 'export const v = 0;\n');
  await writeFile(scriptFile, '#!/bin/sh\necho v0\n', { mode: 0o755 });
  await chmod(scriptFile, 0o755);

  const server = await gateway((body: Body, res) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (lastUser.includes('TURN_1')) {
      if (!toolMsgs.length) {
        res.end(
          toolCalls(
            {
              id: 'w1',
              name: 'apply_patch',
              arguments: {
                patch: '*** Begin Patch\n*** Update File: app.ts\n@@\n-export const v = 0;\n+export const v = 1;\n*** End Patch',
              },
            },
            {
              id: 'w2',
              name: 'apply_patch',
              arguments: {
                patch: '*** Begin Patch\n*** Update File: build.sh\n@@\n-echo v0\n+echo v1\n*** End Patch',
              },
            },
            {
              id: 'td1',
              name: 'todo_write',
              arguments: { todos: [{ content: 'Step 1 done', status: 'completed' }] },
            },
          ),
        );
      } else {
        res.end(streamed('Turn 1 finished.'));
      }
      return;
    }

    if (lastUser.includes('TURN_2')) {
      if (!toolMsgs.length) {
        res.end(
          toolCalls(
            {
              id: 'w3',
              name: 'apply_patch',
              arguments: {
                patch: '*** Begin Patch\n*** Update File: app.ts\n@@\n-export const v = 1;\n+export const v = 2;\n*** End Patch',
              },
            },
            {
              id: 'w4',
              name: 'apply_patch',
              arguments: {
                patch: '*** Begin Patch\n*** Add File: added.txt\n+new file\n*** End Patch',
              },
            },
            {
              id: 'td2',
              name: 'todo_write',
              arguments: {
                todos: [
                  { content: 'Step 1 done', status: 'completed' },
                  { content: 'Step 2', status: 'in_progress' },
                ],
              },
            },
          ),
        );
      } else {
        res.end(streamed('Turn 2 finished.'));
      }
      return;
    }

    if (lastUser.includes('TURN_3_TAINTED')) {
      if (!toolMsgs.length) {
        res.end(
          toolCalls({ id: 'b1', name: 'bash', arguments: { command: `echo shell > "${taintedFile}"` } }),
        );
      } else if (toolMsgs.length === 1) {
        res.end(
          toolCalls({
            id: 'w5',
            name: 'apply_patch',
            arguments: {
              patch: `*** Begin Patch\n*** Update File: ${taintedFile}\n@@\n-shell\n+after-shell\n*** End Patch`,
            },
          }),
        );
      } else {
        res.end(streamed('Turn 3 finished.'));
      }
      return;
    }

    res.end(streamed('OK'));
  });

  const core = await openCore(root);
  try {
    // Configure two models so we can select a non-default model + custom thinking (`high`) BEFORE Turn 1!
    const baseUrl = `http://127.0.0.1:${server.port}/v1`;
    await core.models.save({
      gateway: {
        name: 'Local',
        baseUrl,
        apiKey: 'test-key',
        models: [
          { id: 'default-m', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
          {
            id: 'custom-reasoner',
            contextWindow: 128_000,
            maxTokens: 8_192,
            reasoning: true,
            thinking: 'low',
            images: false,
          },
        ],
      },
      defaultModel: 'default-m',
      compaction: { enabled: true, thresholdPercent: 85 },
    });

    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectA });
    await core.models.choose({
      conversationId: convId,
      provider: 'wivyn-gateway',
      modelId: 'custom-reasoner',
      thinking: 'high',
    });

    const r1 = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r1, message: 'TURN_1' }),
    );
    await settled(core, convId);

    const r2 = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2, message: 'TURN_2' }),
    );
    await settled(core, convId);

    // Later switch project to `projectB` before Turn 3 to verify historical project restoration on rewind!
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: projectB });
    const r3 = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId: convId,
        requestId: r3,
        message: 'TURN_3_TAINTED',
      }),
    );
    await settled(core, convId);

    // 1. At `A2` (`export const v = 2;\n`), previewing rewind to `r1` sees `app.ts` as CLEAN (matches `A2` post-state, not falsely compared to `A0`!)
    //    and `tainted.txt`, written after a shell command in its turn, as CLEAN too: it still matches its post-state.
    const cleanPreview = await core.rewind.preview({ conversationId: convId, requestId: r1 });
    assert.equal(cleanPreview.undoneTurns, 3);
    assert.equal(cleanPreview.files.find(f => f.path === appFile)?.status, 'clean');
    assert.equal(cleanPreview.files.find(f => f.path === createdFile)?.action, 'delete');
    assert.equal(cleanPreview.files.find(f => f.path === taintedFile)?.status, 'clean');
    assert.equal(cleanPreview.hasUnknownEffects, true);

    // 2. External editor modifies `app.ts` (`A2 -> E`):
    //    - Old `cleanPreview.previewToken` is now rejected as `stale_preview`!
    //    - Fresh preview marks `app.ts` as `conflict` (`external_edit`).
    await writeFile(appFile, 'export const v = 999; // hand-edited\n');
    await assert.rejects(
      core.rewind.apply({
        operationId: randomUUID(),
        conversationId: convId,
        requestId: r1,
        previewToken: cleanPreview.previewToken,
        mode: 'conversation_and_files',
      }),
      err => errorCode(err) === 'stale_preview',
    );

    const conflictPreview = await core.rewind.preview({ conversationId: convId, requestId: r2 });
    assert.equal(conflictPreview.files.find(f => f.path === appFile)?.status, 'conflict');

    // Missing decision for `conflict` file rejects with `unresolved_conflicts`.
    await assert.rejects(
      core.rewind.apply({
        operationId: randomUUID(),
        conversationId: convId,
        requestId: r2,
        previewToken: conflictPreview.previewToken,
        mode: 'conversation_and_files',
      }),
      err => errorCode(err) === 'unresolved_conflicts',
    );

    // 3. Rewind to before `r2` with `skip` on `app.ts`:
    //    - Keeps external edit on `app.ts` (`v = 999`);
    //    - Deletes `added.txt` (created in Turn 2);
    //    - Restores `tainted.txt` to what the write found (the shell's output); the shell's own change stays;
    //    - Forks conversation at Turn 1, preserving Turn 1's Todo (`['Step 1 done']`), while original `convId` keeps all 3 turns!
    const opSkip = randomUUID();
    const appliedR2 = await core.rewind.apply({
      operationId: opSkip,
      conversationId: convId,
      requestId: r2,
      previewToken: conflictPreview.previewToken,
      mode: 'conversation_and_files',
      conflictDecisions: { [appFile]: 'skip' },
    });
    assert.deepEqual(appliedR2.deleted, [createdFile]);
    assert.ok(appliedR2.skipped.includes(appFile));
    assert.ok(!appliedR2.skipped.includes(taintedFile));
    assert.ok(appliedR2.restored.includes(taintedFile));
    assert.equal(await readFile(appFile, 'utf8'), 'export const v = 999; // hand-edited\n');
    await assert.rejects(stat(createdFile), { code: 'ENOENT' });
    assert.equal(await readFile(taintedFile, 'utf8'), 'shell\n');

    // Idempotent retry with the same `operationId` returns identical result without creating a second fork.
    const retrySameOp = await core.rewind.apply({
      operationId: opSkip,
      conversationId: convId,
      requestId: r2,
      previewToken: 'even-different-token-ignored-after-commit',
      mode: 'conversation_and_files',
    });
    assert.deepEqual(retrySameOp, appliedR2);

    // Forked conversation has Turn 1's `Todo` list and `projectA`, while original `convId` still has 3 turns!
    assert.equal((await core.conversations.snapshot({ conversationId: convId })).turns.length, 3);
    assert.equal(
      (await core.conversations.snapshot({ conversationId: appliedR2.forkedConversationId })).turns.length,
      1,
    );
    assert.deepEqual((await core.todo.read({ conversationId: appliedR2.forkedConversationId })).todos, [
      { content: 'Step 1 done', status: 'completed' },
    ]);

    // 4. Rewind BEFORE Turn 1 (`r1`) with `overwrite` on `app.ts`:
    //    - Restores `app.ts` to `A0` (`v = 0`) and `build.sh` to `v0` with `0755` executable mode preserved!
    //    - Forked empty conversation preserves pre-Turn-1 `custom-reasoner`, `thinking: 'high'`, and `projectA` (even though `convId` was later moved to `projectB`)!
    const preTurn1Preview = await core.rewind.preview({ conversationId: convId, requestId: r1 });
    await chmod(scriptFile, 0o644); // flip mode externally to verify mode 0755 is restored too!
    const freshPreTurn1Preview = await core.rewind.preview({ conversationId: convId, requestId: r1 });
    const appliedR1 = await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: r1,
      previewToken: freshPreTurn1Preview.previewToken,
      mode: 'conversation_and_files',
      conflictDecisions: {
        [appFile]: 'overwrite',
        [scriptFile]: 'overwrite',
      },
    });
    void preTurn1Preview;

    assert.equal(await readFile(appFile, 'utf8'), 'export const v = 0;\n');
    assert.equal(await readFile(scriptFile, 'utf8'), '#!/bin/sh\necho v0\n');
    assert.equal((await stat(scriptFile)).mode & 0o777, 0o755, 'executable 0755 mode is restored');

    const fork0Composer = await core.models.composer({ conversationId: appliedR1.forkedConversationId });
    assert.equal(fork0Composer.current, 'custom-reasoner');
    assert.equal(fork0Composer.thinking, 'high');
    const fork0Meta = (await core.conversations.list({})).conversations.find(
      c => c.conversationId === appliedR1.forkedConversationId,
    );
    assert.equal(
      fork0Meta?.project?.cwd,
      projectA,
      'pre-Turn-1 historical projectA is restored rather than later projectB',
    );
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('rewind deletes a file created in the same tool batch as a background process', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-parallel-'));
  const project = await realpath(await mkdtemp(join(root, 'proj-')));
  const created = join(project, 'notes.txt');
  const server = await gateway((body: Body, res) => {
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (body.messages.slice(lastUserIdx + 1).some(m => m.role === 'tool'))
      return void res.end(streamed('Done.'));
    // The shape that left the file behind in Nightly: one model message with a write and a process side by side.
    res.end(
      toolCalls(
        {
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: '*** Begin Patch\n*** Add File: notes.txt\n+hello\n*** End Patch' },
        },
        { id: 'p1', name: 'process_start', arguments: { command: 'echo started' } },
      ),
    );
  });
  const core = await openCore(root, { env: server.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.update({ action: 'project', conversationId, cwd: project });
    const requestId = randomUUID();
    await core.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'write and run' }),
    );
    await settled(core, conversationId);
    assert.equal(await readFile(created, 'utf8'), 'hello\n');

    const preview = await core.rewind.preview({ conversationId, requestId });
    assert.equal(preview.hasUnknownEffects, true);
    assert.deepEqual(
      preview.files.map(f => [f.path, f.status, f.action]),
      [[created, 'clean', 'delete']],
    );
    const applied = await core.rewind.apply({
      operationId: randomUUID(),
      conversationId,
      requestId,
      previewToken: preview.previewToken,
      mode: 'conversation_and_files',
    });
    assert.deepEqual(applied.deleted, [created]);
    await assert.rejects(stat(created), { code: 'ENOENT' });
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('apply journal self-heals on startup before harness.resume() across crashes at every step', async () => {
  for (const faultPoint of ['after_journal_init', 'after_first_file', 'before_fork'] as RewindFaultPoint[]) {
    const root = await mkdtemp(join(tmpdir(), `wivyn-rewind-crash-${faultPoint}-`));
    const project = await realpath(await mkdtemp(join(root, 'proj-')));
    const f1 = join(project, 'one.txt');
    const f2 = join(project, 'two.txt');
    await writeFile(f1, 'one-v0\n');

    const server = await gateway((body: Body, res) => {
      const toolMsgs = body.messages.filter(m => m.role === 'tool');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!toolMsgs.length) {
        res.end(
          toolCalls(
            {
              id: 'c1',
              name: 'apply_patch',
              arguments: { patch: '*** Begin Patch\n*** Update File: one.txt\n@@\n-one-v0\n+one-v1\n*** End Patch' },
            },
            {
              id: 'c2',
              name: 'apply_patch',
              arguments: { patch: '*** Begin Patch\n*** Add File: two.txt\n+two-created\n*** End Patch' },
            },
          ),
        );
      } else {
        res.end(streamed('Edited both.'));
      }
    });

    let shouldFault = true;
    const makeModules = () =>
      builtInModules({ env: server.env() }).map(mod =>
        mod === builtInModules()[7] // replace default rewind with fault-injectable rewindModule; match by instantiating cleanly below
          ? mod
          : mod,
      );
    void makeModules;

    const openWithFault = async () => {
      const base = builtInModules({ env: server.env() });
      const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
      // Replace the `rewind` factory (installed right after `changes`) with our fault-injecting instance.
      const factories = base.map((factory, idx) =>
        idx === rewindIndex
          ? rewindModule({
              onFault(point) {
                if (shouldFault && point === faultPoint) {
                  throw new Error(`injected_crash_${faultPoint}`);
                }
              },
            })
          : factory,
      );
      const host = await openRuntime({
        home: join(root, 'home'),
        dataDirectory: join(root, 'data'),
        modules: factories,
        off: ['title'],
      });
      const transport = () => ({
        call: (m: string, method: string, input: unknown) => host.call({ module: m, method, input }),
        on: () => () => {},
      });
      return {
        host,
        conversations: createClient(conversations, transport),
        changes: createClient(changes, transport),
        rewind: createClient(rewind, transport),
        models: createClient(models, transport),
        todo: createClient(todo, transport),
      };
    };

    let inst = await openWithFault();
    try {
      const convId = (await inst.conversations.list({})).conversations[0]!.conversationId;
      await inst.conversations.update({ action: 'project', conversationId: convId, cwd: project });
      const reqId = randomUUID();
      await inst.conversations.submit(
        SubmissionSchema.parse({
          schemaVersion: 1,
          conversationId: convId,
          requestId: reqId,
          message: 'Edit two files',
        }),
      );
      await settled({ conversations: inst.conversations } as never, convId);

      assert.equal(await readFile(f1, 'utf8'), 'one-v1\n');
      assert.equal(await readFile(f2, 'utf8'), 'two-created\n');

      const preview = await inst.rewind.preview({ conversationId: convId, requestId: reqId });
      const opId = randomUUID();
      await assert.rejects(
        inst.rewind.apply({
          operationId: opId,
          conversationId: convId,
          requestId: reqId,
          previewToken: preview.previewToken,
          mode: 'conversation_and_files',
        }),
        /module_failed|injected_crash/,
      );

      // Simulate restart after crash: `rewind.ready()` completes the unfinished journal BEFORE `harness.resume()`!
      await inst.host.close();
      shouldFault = false;
      inst = await openWithFault();

      assert.equal(await readFile(f1, 'utf8'), 'one-v0\n', `f1 restored after crash at ${faultPoint}`);
      await assert.rejects(stat(f2), { code: 'ENOENT' }, `f2 deleted after crash at ${faultPoint}`);
      const allConvs = await inst.conversations.list({});
      assert.equal(
        allConvs.conversations.length,
        2,
        `exact single fork published after crash at ${faultPoint}`,
      );
      assert.equal(
        allConvs.selectedConversationId,
        allConvs.conversations[1]!.conversationId,
        'forked conversation is selected',
      );
    } finally {
      await inst.host.close().catch(() => {});
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('a failed file recovery does not block startup and never silently overwrites later edits on subsequent restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-stuck-'));
  const project = await realpath(await mkdtemp(join(root, 'proj-')));
  const file = join(project, 'one.txt');
  await writeFile(file, 'one-v0\n');

  const server = await gateway((body: Body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!body.messages.some(m => m.role === 'tool')) {
      res.end(
        toolCalls({
          id: 'c1',
          name: 'apply_patch',
          arguments: { patch: '*** Begin Patch\n*** Update File: one.txt\n@@\n-one-v0\n+one-v1\n*** End Patch' },
        }),
      );
    } else {
      res.end(streamed('Edited.'));
    }
  });

  let crash = true;
  const open = async () => {
    const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
    const host = await openRuntime({
      home: join(root, 'home'),
      dataDirectory: join(root, 'data'),
      modules: builtInModules({ env: server.env() }).map((factory, idx) =>
        idx === rewindIndex
          ? rewindModule({
              onFault(point) {
                if (crash && point === 'after_journal_init') throw new Error('injected_crash');
              },
            })
          : factory,
      ),
      off: ['title'],
    });
    const transport = () => ({
      call: (m: string, method: string, input: unknown) => host.call({ module: m, method, input }),
      on: () => () => {},
    });
    return {
      host,
      conversations: createClient(conversations, transport),
      rewind: createClient(rewind, transport),
    };
  };

  let inst = await open();
  try {
    const conversationId = (await inst.conversations.list({})).conversations[0]!.conversationId;
    await inst.conversations.update({ action: 'project', conversationId, cwd: project });
    const requestId = randomUUID();
    await inst.conversations.submit(
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Edit' }),
    );
    await settled({ conversations: inst.conversations } as never, conversationId);
    const preview = await inst.rewind.preview({ conversationId, requestId });
    const operationId = randomUUID();
    await assert.rejects(
      inst.rewind.apply({
        operationId,
        conversationId,
        requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_and_files',
      }),
    );
    await inst.host.close();
    crash = false;

    // 1. A read-only project makes the pending restore step fail during recovery.
    //    Startup stays alive and marks the journal failed so blind disk writes are disarmed.
    await chmod(project, 0o500);
    inst = await open();
    assert.equal(
      (await inst.conversations.list({})).conversations.length,
      1,
      'runtime opens without the fork',
    );
    assert.equal(await readFile(file, 'utf8'), 'one-v1\n');
    await inst.host.close();

    // 2. Permissions return and the owner continues editing the file.
    //    The next restart MUST NOT silently overwrite the owner's new work back to `one-v0`.
    await chmod(project, 0o755);
    await writeFile(file, 'one-v2-owner-work\n');
    inst = await open();
    assert.equal(
      await readFile(file, 'utf8'),
      'one-v2-owner-work\n',
      'owner edits are preserved across restart',
    );
    assert.equal((await inst.conversations.list({})).conversations.length, 1, 'no surprise fork created');

    // 3. Replaying the failed operationId rejects cleanly without touching disk.
    await assert.rejects(
      inst.rewind.apply({
        operationId,
        conversationId,
        requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_and_files',
      }),
      err => errorCode(err) === 'rewind_recovery_failed',
    );
    assert.equal(await readFile(file, 'utf8'), 'one-v2-owner-work\n');
  } finally {
    await chmod(project, 0o755).catch(() => {});
    await inst.host.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
