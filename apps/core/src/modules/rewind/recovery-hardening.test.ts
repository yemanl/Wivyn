import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  conversations,
  createClient,
  errorCode,
  rewind,
  SubmissionSchema,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { openRuntime } from '../../runtime/runtime.js';
import { gateway, settled, streamed, toolCalls } from '../../testing/core.js';
import { BUILT_IN_MODULE_NAMES, builtInModules } from '../index.js';
import { type RewindFaultPoint, rewindModule } from './index.js';
import { RewindJournalDoc } from './journal.js';

type Body = { messages: { role: string; content: unknown }[] };

test('changes.gcBlobs() preserves baseline blobs referenced by a pending RewindJournalDoc and reclaims them after completion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-gc-'));
  const project = await realpath(await mkdtemp(join(root, 'proj-')));
  const file = join(project, 'tracked.txt');
  await writeFile(file, 'baseline-v0\n');

  const server = await gateway((body: Body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!body.messages.some(m => m.role === 'tool')) {
      res.end(
        toolCalls({
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: '*** Begin Patch\n*** Update File: tracked.txt\n@@\n-baseline-v0\n+modified-v1\n*** End Patch' },
        }),
      );
    } else {
      res.end(streamed('Updated.'));
    }
  });

  let crash = true;
  let capturedCtx: ModuleContext | undefined;
  const open = async () => {
    const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
    const captureModule = defineModule(ctx => {
      capturedCtx = ctx;
      return { name: 'test-capture' };
    });
    const host = await openRuntime({
      home: join(root, 'home'),
      dataDirectory: join(root, 'data'),
      modules: [
        ...builtInModules({ env: server.env() }).map((factory, idx) =>
          idx === rewindIndex
            ? rewindModule({
                onFault(point) {
                  if (crash && point === 'after_journal_init') throw new Error('injected_crash');
                },
              })
            : factory,
        ),
        captureModule,
      ],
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
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Edit tracked.txt' }),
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

    const journal = await capturedCtx!.harness().snapshot(RewindJournalDoc, BACKGROUND_CONTEXT);
    const pendingEntry = journal?.entries.find(e => e.operationId === operationId);
    assert.equal(pendingEntry?.status, 'pending');
    const baselineBlobHash = pendingEntry?.steps[0]?.blobHash;
    assert.ok(baselineBlobHash, 'pending journal step must reference baseline blobHash');

    // Simulate TurnChangesDoc trimming/eviction removing all turn references to the baseline blob
    // while the RewindJournalDoc entry is still pending.
    const nativeHandle = await capturedCtx!.use('conversations').resolve(conversationId);
    await nativeHandle.commit(
      tx => capturedCtx!.use('changes').trimFork(tx, nativeHandle.id, new Set()),
      BACKGROUND_CONTEXT,
    );

    // GC MUST keep the pending rewind's baseline blob alive!
    const removedWhilePending = await capturedCtx!.use('changes').gcBlobs();
    assert.equal(removedWhilePending, 0);
    assert.deepEqual(
      await capturedCtx!.use('changes').readBlob(baselineBlobHash),
      Buffer.from('baseline-v0\n'),
      'pending rewind baseline blob must survive gcBlobs()',
    );

    // Reopen Core: rewind recovery restores `tracked.txt` from the preserved blob and marks journal completed.
    await inst.host.close();
    crash = false;
    inst = await open();
    assert.equal(await readFile(file, 'utf8'), 'baseline-v0\n');

    const completedJournal = await capturedCtx!.harness().snapshot(RewindJournalDoc, BACKGROUND_CONTEXT);
    assert.equal(
      completedJournal?.entries.find(e => e.operationId === operationId)?.status,
      'completed',
    );

    // Now that the journal is completed and TurnChangesDoc no longer references it, GC reclaims the blob.
    const removedAfterComplete = await capturedCtx!.use('changes').gcBlobs();
    assert.equal(removedAfterComplete, 1);
    assert.equal(await capturedCtx!.use('changes').readBlob(baselineBlobHash), null);
  } finally {
    await inst.host.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('rewind crash recovery refuses blind overwrite/delete when disk changed during downtime, and still self-heals when step already landed on disk', async () => {
  for (const mode of ['external_edit_restore', 'external_edit_delete', 'already_landed_on_disk'] as const) {
    const root = await mkdtemp(join(tmpdir(), `wivyn-rewind-downtime-${mode}-`));
    const project = await realpath(await mkdtemp(join(root, 'proj-')));
    const f1 = join(project, 'one.txt');
    const f2 = join(project, 'two.txt');
    await writeFile(f1, 'one-v0\n');

    const server = await gateway((body: Body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (!body.messages.some(m => m.role === 'tool')) {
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

    const faultPoint: RewindFaultPoint = mode === 'external_edit_delete' ? 'after_first_file' : 'after_journal_init';
    let crash = true;
    let capturedCtx: ModuleContext | undefined;

    const open = async () => {
      const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
      const captureModule = defineModule(ctx => {
        capturedCtx = ctx;
        return { name: 'test-capture' };
      });
      const host = await openRuntime({
        home: join(root, 'home'),
        dataDirectory: join(root, 'data'),
        modules: [
          ...builtInModules({ env: server.env() }).map((factory, idx) =>
            idx === rewindIndex
              ? rewindModule({
                  onFault(point) {
                    if (crash && point === faultPoint) throw new Error(`injected_crash_${point}`);
                  },
                })
              : factory,
          ),
          captureModule,
        ],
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
        SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Edit two files' }),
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

      if (mode === 'external_edit_restore') {
        await writeFile(f1, 'one-owner-downtime-edit\n');
        inst = await open();
        assert.equal(await readFile(f1, 'utf8'), 'one-owner-downtime-edit\n', 'downtime edit on restore target preserved');
        assert.equal(await readFile(f2, 'utf8'), 'two-created\n');
        assert.equal((await inst.conversations.list({})).conversations.length, 1, 'no surprise fork published');
        const journal = await capturedCtx!.harness().snapshot(RewindJournalDoc, BACKGROUND_CONTEXT);
        const entry = journal?.entries.find(e => e.operationId === operationId);
        assert.equal(entry?.status, 'failed');
        assert.equal(entry?.failedReason, 'rewind_disk_state_changed');
        await assert.rejects(
          inst.rewind.apply({
            operationId,
            conversationId,
            requestId,
            previewToken: preview.previewToken,
            mode: 'conversation_and_files',
          }),
          err => errorCode(err) === 'rewind_disk_state_changed',
        );
      } else if (mode === 'external_edit_delete') {
        await writeFile(f2, 'two-owner-downtime-edit\n');
        inst = await open();
        assert.equal(await readFile(f1, 'utf8'), 'one-v0\n');
        assert.equal(await readFile(f2, 'utf8'), 'two-owner-downtime-edit\n', 'downtime edit on delete target preserved');
        assert.equal((await inst.conversations.list({})).conversations.length, 1);
        const journal = await capturedCtx!.harness().snapshot(RewindJournalDoc, BACKGROUND_CONTEXT);
        const entry = journal?.entries.find(e => e.operationId === operationId);
        assert.equal(entry?.status, 'failed');
        assert.equal(entry?.failedReason, 'rewind_disk_state_changed');
      } else {
        // Simulate crash right AFTER step 0's `rename` landed on disk, BEFORE `steps[0].applied = true` committed.
        await writeFile(f1, 'one-v0\n');
        inst = await open();
        assert.equal(await readFile(f1, 'utf8'), 'one-v0\n');
        await assert.rejects(stat(f2), { code: 'ENOENT' });
        assert.equal((await inst.conversations.list({})).conversations.length, 2, 'idempotent recovery completes fork');
      }
    } finally {
      await inst.host.close().catch(() => {});
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('single-step failure during live rewind.apply converges journal to failed instead of leaving it pending', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-rewind-step-converge-'));
  const project = await realpath(await mkdtemp(join(root, 'proj-')));
  const f1 = join(project, 'one.txt');
  const f2 = join(project, 'two.txt');
  await writeFile(f1, 'one-v0\n');
  await writeFile(f2, 'two-v0\n');

  const server = await gateway((body: Body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (!body.messages.some(m => m.role === 'tool')) {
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
            arguments: { patch: '*** Begin Patch\n*** Update File: two.txt\n@@\n-two-v0\n+two-v1\n*** End Patch' },
          },
        ),
      );
    } else {
      res.end(streamed('Edited both.'));
    }
  });

  let capturedCtx: ModuleContext | undefined;
  let corruptSecondFile = true;
  const open = async () => {
    const rewindIndex = BUILT_IN_MODULE_NAMES.indexOf('rewind');
    const captureModule = defineModule(ctx => {
      capturedCtx = ctx;
      return { name: 'test-capture' };
    });
    const host = await openRuntime({
      home: join(root, 'home'),
      dataDirectory: join(root, 'data'),
      modules: [
        ...builtInModules({ env: server.env() }).map((factory, idx) =>
          idx === rewindIndex
            ? rewindModule({
                async onFault(point) {
                  // Mutate step 2's target file externally mid-apply without crashing the process.
                  if (corruptSecondFile && point === 'after_first_file') {
                    corruptSecondFile = false;
                    await writeFile(f2, 'two-concurrent-external-edit\n');
                  }
                },
              })
            : factory,
        ),
        captureModule,
      ],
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
      SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message: 'Edit both' }),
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
      err => errorCode(err) === 'rewind_disk_state_changed',
    );

    // Journal MUST have converged immediately to `failed` (never left stuck in `pending`).
    const journal = await capturedCtx!.harness().snapshot(RewindJournalDoc, BACKGROUND_CONTEXT);
    const entry = journal?.entries.find(e => e.operationId === operationId);
    assert.equal(entry?.status, 'failed');
    assert.equal(entry?.failedReason, 'rewind_disk_state_changed');
    assert.equal(await readFile(f2, 'utf8'), 'two-concurrent-external-edit\n');

    // Restarting Core must NOT touch `two.txt` or create a surprise fork.
    await inst.host.close();
    inst = await open();
    assert.equal(await readFile(f2, 'utf8'), 'two-concurrent-external-edit\n');
    assert.equal((await inst.conversations.list({})).conversations.length, 1);

    // Retrying with the same operationId rejects cleanly with the converged failure code.
    await assert.rejects(
      inst.rewind.apply({
        operationId,
        conversationId,
        requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_and_files',
      }),
      err => errorCode(err) === 'rewind_disk_state_changed',
    );
  } finally {
    await inst.host.close().catch(() => {});
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
