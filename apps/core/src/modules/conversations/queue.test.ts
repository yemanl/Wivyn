import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { InboxState } from '@earendil-works/pi-durable';
import { errorCode, SubmissionSchema, type QueueMode } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT, defineModule, type ModuleContext } from '../../runtime/module.js';
import { outcomes } from '../../testing/outcomes.js';
import { gateway, openCore, settled, streamed, until } from '../../testing/core.js';
import { Admissions, LedgerSchema } from './registry.js';

const submission = (
  conversationId: string,
  message: string,
  options: { requestId?: string; mode?: QueueMode; files?: string[] } = {},
) =>
  SubmissionSchema.parse({
    schemaVersion: 1,
    conversationId,
    requestId: options.requestId ?? randomUUID(),
    message,
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.files ? { files: options.files } : {}),
  });

test('mid-turn followUp/interject queueing, snapshot.queued projection, and selective dequeue without cancelling live turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-queue-'));
  const attachedFile = join(root, 'context.txt');
  await writeFile(attachedFile, 'attached note');

  let holdFirst = true;
  let heldResponse: ServerResponse | undefined;
  let calls = 0;

  const model = await gateway((body, response) => {
    calls++;
    const lastUser = body.messages.filter(m => m.role === 'user').at(-1);
    const label =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : Array.isArray(lastUser?.content)
          ? (lastUser.content.find(
              (b): b is { type: string; text: string } => typeof b === 'object' && b !== null && 'text' in b,
            )?.text ?? 'answer')
          : 'answer';

    if (holdFirst && calls === 1) {
      holdFirst = false;
      heldResponse = response;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return;
    }

    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Answer: ${label}`));
  });

  const core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    const first = submission(conversationId, 'First live turn.');
    const second = submission(conversationId, 'Second follow-up turn.', {
      mode: 'followUp',
      files: [attachedFile],
    });
    const third = submission(conversationId, 'Third interject turn.', { mode: 'interject' });

    await core.conversations.submit(first);
    await until(() => heldResponse !== undefined);

    await core.conversations.submit(second);
    await core.conversations.submit(third);

    // Idempotent retry with identical mode succeeds; changing mode on the same requestId conflicts.
    await core.conversations.submit(second);
    await assert.rejects(
      core.conversations.submit({ ...second, mode: 'interject' }),
      error => errorCode(error) === 'request_id_conflict',
    );

    const queuedSnapshot = await core.conversations.snapshot({ conversationId });
    assert.deepEqual(queuedSnapshot.queued, [
      { requestId: second.requestId, message: second.message, mode: 'followUp', files: [attachedFile] },
      { requestId: third.requestId, message: third.message, mode: 'interject' },
    ]);

    // Dequeue an unknown requestId -> not_found.
    const unknownId = SubmissionSchema.shape.requestId.parse(randomUUID());
    assert.deepEqual(await core.conversations.dequeue({ conversationId, requestId: unknownId }), {
      requestId: unknownId,
      outcome: 'not_found',
    });

    // Dequeue the currently placed live turn -> already_placed.
    assert.deepEqual(await core.conversations.dequeue({ conversationId, requestId: first.requestId }), {
      requestId: first.requestId,
      outcome: 'already_placed',
    });

    // Dequeue the queued followUp item -> removed, emits changed, leaves live turn & interject intact.
    const eventsBefore = core.events.length;
    assert.deepEqual(await core.conversations.dequeue({ conversationId, requestId: second.requestId }), {
      requestId: second.requestId,
      outcome: 'removed',
    });
    assert.ok(
      core.events
        .slice(eventsBefore)
        .some(
          event =>
            event.module === 'conversations' &&
            (event.payload as { conversationId: string }).conversationId === conversationId,
        ),
      'dequeue emits conversations changed event',
    );

    const afterDequeue = await core.conversations.snapshot({ conversationId });
    assert.deepEqual(afterDequeue.queued, [
      { requestId: third.requestId, message: third.message, mode: 'interject' },
    ]);
    assert.equal(outcomes(afterDequeue)[0]?.outcome.status, 'pending', 'live turn remains running');

    // Release the held first turn; it completes and then the queued interject turn runs and completes.
    heldResponse!.end(streamed('Answer: First live turn.'));

    const finalSnapshot = await settled(core, conversationId);
    assert.deepEqual(finalSnapshot.queued, []);
    const byId = new Map(outcomes(finalSnapshot).map(item => [item.requestId, item.outcome]));
    assert.deepEqual(byId.get(first.requestId), { status: 'answered', answer: 'Answer: First live turn.' });
    assert.deepEqual(byId.get(second.requestId), { status: 'cancelled', partial: '' });
    assert.deepEqual(byId.get(third.requestId), { status: 'answered', answer: 'Answer: Third interject turn.' });

    // Dequeue a settled request -> settled.
    assert.deepEqual(await core.conversations.dequeue({ conversationId, requestId: first.requestId }), {
      requestId: first.requestId,
      outcome: 'settled',
    });
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('legacy ledger row stored with mode steer loads as interject and recovery maps it to Pi steer', async () => {
  const convId = randomUUID();
  const legacyReqId = randomUUID();

  // Wire protocol does not accept legacy 'steer'.
  assert.equal(
    SubmissionSchema.safeParse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: legacyReqId,
      message: 'Legacy interject.',
      mode: 'steer',
    }).success,
    false,
  );

  // Read-side ledger schema normalizes legacy 'steer' to 'interject'.
  const parsed = LedgerSchema.parse({
    conversationId: convId,
    requests: [{ requestId: legacyReqId, message: 'Legacy interject.', mode: 'steer' }],
  });
  assert.equal(parsed.requests[0]?.mode, 'interject');

  const root = await mkdtemp(join(tmpdir(), 'wivyn-queue-legacy-'));
  let holdNext = true;
  let heldResponse: ServerResponse | undefined;
  const model = await gateway((body, response) => {
    const lastUser = body.messages.filter(m => m.role === 'user').at(-1);
    const label = typeof lastUser?.content === 'string' ? lastUser.content : 'answer';
    if (holdNext) {
      holdNext = false;
      heldResponse = response;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Answer: ${label}`));
  });

  let ctx!: ModuleContext;
  const capture = () =>
    defineModule(c => ({
      name: 'probe-legacy-queue',
      start() {
        ctx = c;
      },
    }));

  let core = await openCore(root, { env: model.env(), extra: [capture()] });
  try {
    const conversationId = await core.root();
    const first = submission(conversationId, 'First live turn.');
    await core.conversations.submit(first);
    await until(() => heldResponse !== undefined);

    // Persist an unsubmitted legacy ledger row with mode 'steer' before restart.
    const native = await ctx.use('conversations').resolve(conversationId);
    await native.commit(async tx => {
      const doc = await tx.doc(Admissions, native.id);
      doc.requests.push({
        requestId: legacyReqId,
        message: 'Legacy interject.',
        mode: 'steer' as unknown as QueueMode,
      });
    }, BACKGROUND_CONTEXT);

    await core.close();
    heldResponse = undefined;
    holdNext = true;

    // Reopen: startup parses the legacy row and recovery resubmits it to Pi Durable as whenBusy: 'steer'.
    core = await openCore(root, { env: model.env(), extra: [capture()] });
    await until(() => heldResponse !== undefined);
    await until(async () => (await core.conversations.snapshot({ conversationId })).queued.length === 1);

    const reopenedNative = await ctx.use('conversations').resolve(conversationId);
    const watch = await reopenedNative.watch(BACKGROUND_CONTEXT, { min: 1, max: 1 });
    let piInboxModes: string[];
    try {
      piInboxModes = ((watch.value.docs['pi.inbox'] as InboxState | undefined)?.items ?? []).map(i => i.mode);
    } finally {
      await watch.stop();
    }
    assert.deepEqual(piInboxModes, ['steer']);

    const snap = await core.conversations.snapshot({ conversationId });
    assert.deepEqual(snap.queued, [
      { requestId: legacyReqId, message: 'Legacy interject.', mode: 'interject' },
    ]);

    heldResponse!.end(streamed('Answer: First live turn.'));
    const done = await settled(core, conversationId);
    const byId = new Map(outcomes(done).map(item => [item.requestId, item.outcome]));
    assert.deepEqual(byId.get(legacyReqId), { status: 'answered', answer: 'Answer: Legacy interject.' });
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
