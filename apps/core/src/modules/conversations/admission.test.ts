import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { errorCode, SubmissionSchema } from '@wivyn/protocol';
import { outcomes } from '../../testing/outcomes.js';
import { chunk, gateway, openCore, settled, streamed, until } from '../../testing/core.js';

/** A gateway that answers, holds the request open, fails, or streams a partial answer and holds. */
async function fakeGateway() {
  let mode: 'answer' | 'hold' | 'fail' | 'partial' = 'answer';
  let calls = 0;
  const server = await gateway((_body, response, request) => {
    calls++;
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, 'Bearer offline-test-key');
    if (mode === 'hold') return;
    if (mode === 'fail') {
      response.writeHead(401);
      response.end(
        JSON.stringify({ error: { message: 'PRIVATE_ERROR_SENTINEL', type: 'authentication_error' } }),
      );
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // One content delta, then the stream stays open with no finish: the turn hangs mid-generation.
    if (mode === 'partial') {
      response.write(chunk({ role: 'assistant', content: 'Partial answer text.' }, null));
      return;
    }
    response.end(streamed('Deterministic answer.'));
  });
  return {
    ...server,
    calls: () => calls,
    mode: (value: typeof mode) => {
      mode = value;
    },
  };
}

const submission = (conversationId: string, message: string) =>
  SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message });

test('SQLite commits real Harness answers, stable identity and request deduplication across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-admission-'));
  const model = await fakeGateway();
  let core = await openCore(root, { env: model.env() });
  try {
    await assert.rejects(openCore(root, { env: model.env() }), /locked/);
    const conversationId = await core.root();
    const input = submission(conversationId, 'Synthetic durability diagnostic.');
    await assert.rejects(
      core.conversations.submit({
        ...input,
        conversationId: SubmissionSchema.shape.conversationId.parse(randomUUID()),
      }),
      error => errorCode(error) === 'unknown_conversation',
    );
    await Promise.all([core.conversations.submit(input), core.conversations.submit(input)]);
    const answer = await settled(core, conversationId);
    assert.equal(outcomes(answer).length, 1);
    assert.deepEqual(outcomes(answer)[0]?.outcome, { status: 'answered', answer: 'Deterministic answer.' });
    assert.equal(model.calls(), 1);
    await assert.rejects(
      core.conversations.submit({ ...input, message: 'Different payload.' }),
      error => errorCode(error) === 'request_id_conflict',
    );
    await core.close();
    core = await openCore(root, { env: model.env() });
    assert.equal(await core.root(), conversationId);
    assert.deepEqual(outcomes(await core.conversations.snapshot({ conversationId })), outcomes(answer));
    await core.conversations.submit(input);
    await settled(core, conversationId);
    assert.equal(model.calls(), 1);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('an interrupted provider call resumes from the saved input, with no partial answer committed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-recovery-'));
  const model = await fakeGateway();
  model.mode('hold');
  let core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(submission(conversationId, 'Synthetic interrupted request.'));
    await until(() => model.calls() === 1);
    assert.equal(
      outcomes(await core.conversations.snapshot({ conversationId }))[0]?.outcome.status,
      'pending',
    );
    await core.close();
    core = await openCore(root);
    const paused = await core.conversations.snapshot({ conversationId });
    assert.equal(paused.progress.state, 'awaiting_configuration');
    assert.equal(outcomes(paused)[0]?.outcome.status, 'pending');
    await pause(50);
    assert.equal(model.calls(), 1);
    await core.close();
    model.mode('answer');
    core = await openCore(root, { env: model.env() });
    const recovered = await settled(core, conversationId);
    assert.equal(outcomes(recovered).length, 1);
    assert.deepEqual(outcomes(recovered)[0]?.outcome, {
      status: 'answered',
      answer: 'Deterministic answer.',
    });
    assert.equal(model.calls(), 2);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a provider failure is terminal and the snapshot never carries raw SDK errors or keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-failure-'));
  const model = await fakeGateway();
  model.mode('fail');
  const core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(submission(conversationId, 'Synthetic failure diagnostic.'));
    const failed = await settled(core, conversationId);
    assert.deepEqual(outcomes(failed)[0]?.outcome, { status: 'failed', code: 'provider_failed' });
    assert.equal(JSON.stringify(failed).includes('PRIVATE_ERROR_SENTINEL'), false);
    assert.equal(JSON.stringify(failed).includes('offline-test-key'), false);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancel aborts a held turn, keeps the saved message and the generated partial, and survives reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cancel-'));
  const model = await fakeGateway();
  model.mode('partial');
  let core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    const input = submission(conversationId, 'Synthetic cancellable request.');
    await core.conversations.submit(input);
    await until(() => model.calls() > 0);
    await pause(250); // let the partial delta accumulate before the abort
    const turn = { conversationId, requestId: input.requestId };
    assert.deepEqual(await core.conversations.cancel(turn), {
      requestId: input.requestId,
      outcome: { status: 'cancelled' },
    });
    const snapshot = await settled(core, conversationId);
    assert.equal(outcomes(snapshot)[0]?.message, input.message);
    assert.deepEqual(outcomes(snapshot)[0]?.outcome, {
      status: 'cancelled',
      partial: 'Partial answer text.',
    });
    assert.equal(snapshot.progress.state, 'idle');
    // Settled fast path: the same cancel repeats the same terminal outcome without new native work.
    assert.deepEqual(await core.conversations.cancel(turn), {
      requestId: input.requestId,
      outcome: { status: 'cancelled' },
    });
    await assert.rejects(
      core.conversations.cancel({ ...turn, requestId: randomUUID() }),
      error => errorCode(error) === 'unknown_request',
    );
    await assert.rejects(
      core.conversations.cancel({ conversationId: randomUUID(), requestId: input.requestId }),
      error => errorCode(error) === 'unknown_conversation',
    );
    await core.close();
    core = await openCore(root, { env: model.env() });
    assert.deepEqual(outcomes(await core.conversations.snapshot({ conversationId }))[0]?.outcome, {
      status: 'cancelled',
      partial: 'Partial answer text.',
    });
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('cancel withdraws queued inputs together with the live turn and reports answered races', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-cancel-queue-'));
  const model = await fakeGateway();
  model.mode('hold');
  const core = await openCore(root, { env: model.env() });
  try {
    const conversationId = await core.root();
    const first = submission(conversationId, 'First held request.');
    const second = submission(conversationId, 'Second queued request.');
    await core.conversations.submit(first);
    await until(() => model.calls() > 0);
    await core.conversations.submit(second);
    assert.deepEqual(await core.conversations.cancel({ conversationId, requestId: second.requestId }), {
      requestId: second.requestId,
      outcome: { status: 'cancelled' },
    });
    const stopped = await settled(core, conversationId);
    assert.deepEqual(
      outcomes(stopped).map(request => request.outcome.status),
      ['cancelled', 'cancelled'],
    );
    assert.equal(stopped.progress.state, 'idle');
    model.mode('answer');
    const third = submission(conversationId, 'Third request, answered.');
    await core.conversations.submit(third);
    assert.deepEqual(outcomes(await settled(core, conversationId))[2]?.outcome, {
      status: 'answered',
      answer: 'Deterministic answer.',
    });
    // A cancel racing a finished turn reports the finished state instead of cancelling it.
    assert.deepEqual(await core.conversations.cancel({ conversationId, requestId: third.requestId }), {
      requestId: third.requestId,
      outcome: { status: 'answered' },
    });
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('without a model, admission and cancel answer agent_not_configured', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-keyless-'));
  const core = await openCore(root);
  try {
    assert.equal(await core.models.readiness({}), 'not_configured');
    const conversationId = await core.root();
    const input = submission(conversationId, 'Synthetic keyless request.');
    await assert.rejects(
      core.conversations.submit(input),
      error => errorCode(error) === 'agent_not_configured',
    );
    await assert.rejects(
      core.conversations.cancel({ conversationId, requestId: input.requestId }),
      error => errorCode(error) === 'agent_not_configured',
    );
    assert.deepEqual((await core.conversations.snapshot({ conversationId })).turns, []);
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});
