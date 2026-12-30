import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createModels } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { Harness, defineDoc, createRegistry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { SubmissionSchema } from '@wivyn/protocol';
import { outcomes } from '../../testing/outcomes.js';
import { gateway, openCore, streamed, until, type TestCore } from '../../testing/core.js';

/** A gateway that answers `Answer: <last user message>`, and holds any message containing `HOLD` until released. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-conversations-'));
  let held = 'HOLD';
  const calls: { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }[] =
    [];
  const model = await gateway((body, response) => {
    const call = body as (typeof calls)[number];
    calls.push(call);
    const last = call.messages.filter(message => message.role === 'user').at(-1)!.content;
    if (last.includes(held)) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Answer: ${last}`));
  });
  return {
    root,
    env: model.env('synthetic'),
    calls,
    release: () => {
      held = 'NEVER_HOLD';
    },
    async close() {
      await model.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const input = (conversationId: string, message: string, requestId = randomUUID()) =>
  SubmissionSchema.parse({ schemaVersion: 1, conversationId, message, requestId });
async function answered(core: TestCore, conversationId: string) {
  await until(async () =>
    outcomes(await core.conversations.snapshot({ conversationId })).every(
      item => item.outcome.status === 'answered',
    ),
  );
  return core.conversations.snapshot({ conversationId });
}

test('native A/B/C isolation, independent work, scoped retries, archived metadata and all-conversation recovery', async () => {
  const f = await fixture();
  let core = await openCore(f.root, { env: f.env });
  try {
    const [a] = (await core.conversations.list({})).conversations;
    assert.ok(a);
    const creationId = randomUUID();
    const [b, duplicate, c] = await Promise.all([
      core.conversations.create({ conversationId: creationId }),
      core.conversations.create({ conversationId: creationId }),
      core.conversations.create({ conversationId: randomUUID() }),
    ]);
    assert.deepEqual(duplicate, b);
    assert.equal((await core.conversations.list({})).conversations.length, 3);
    assert.deepEqual(
      core.events.filter(event => event.module === 'conversations').length,
      2,
      'one changed event per created conversation',
    );
    const requestId = randomUUID();
    const ai = input(a.conversationId, 'A HOLD', requestId);
    const bi = input(b.conversationId, 'B independent', requestId);
    const ci = input(c.conversationId, 'C isolated', requestId);
    await core.conversations.submit(ai);
    await until(() => f.calls.length === 1);
    await Promise.all([
      core.conversations.submit(bi),
      core.conversations.submit(bi),
      core.conversations.submit(ci),
    ]);
    const bs = await answered(core, b.conversationId);
    const cs = await answered(core, c.conversationId);
    assert.equal(
      outcomes(await core.conversations.snapshot({ conversationId: a.conversationId }))[0]?.outcome.status,
      'pending',
    );
    assert.deepEqual(outcomes(bs)[0]?.outcome, { status: 'answered', answer: 'Answer: B independent' });
    assert.deepEqual(outcomes(cs)[0]?.outcome, { status: 'answered', answer: 'Answer: C isolated' });
    // Every installed Module's tools are offered: the host default selection, with no stored list.
    for (const call of f.calls) {
      assert.equal(call.messages.filter(item => item.role === 'user').length, 1);
      assert.deepEqual((call.tools ?? []).map(tool => tool.function.name).sort(), [
        'agent_branch',
        'ask_owner',
        'bash',
        'briefing_generate',
        'codemode',
        'edit',
        'find',
        'followup_task',
        'grep',
        'interrupt_agent',
        'list_agents',
        'lsp',
        'memory_forget',
        'memory_recall',
        'memory_write',
        'proactivity_get',
        'proactivity_update',
        'process_kill',
        'process_output',
        'process_start',
        'read',
        'reminder_cancel',
        'reminder_list',
        'reminder_set',
        'routine_report_silent',
        'send_message',
        'session_search',
        'spawn_agent',
        'todo_write',
        'tool_search',
        'wait_agent',
        'web_fetch',
        'web_search',
        'write',
      ]);
    }
    await assert.rejects(core.conversations.submit({ ...bi, message: 'changed' }), /request_id_conflict/);
    await assert.rejects(
      core.conversations.snapshot({ conversationId: randomUUID() }),
      /unknown_conversation/,
    );
    await assert.rejects(core.conversations.submit(input(randomUUID(), 'Unknown')), /unknown_conversation/);
    await assert.rejects(
      core.conversations.update({ action: 'rename', conversationId: b.conversationId, title: '  ' }),
    );
    const renamed = await core.conversations.update({
      action: 'rename',
      conversationId: b.conversationId,
      title: '  B saved  ',
    });
    assert.equal(renamed.title, 'B saved');
    assert.ok(renamed.updatedAt >= renamed.createdAt);
    await core.pins.set({ conversationId: a.conversationId, pinned: true });
    await core.conversations.update({ action: 'archive', conversationId: a.conversationId, archived: true });
    await core.conversations.update({ action: 'archive', conversationId: b.conversationId, archived: true });
    await assert.rejects(
      core.conversations.submit(input(b.conversationId, 'new while archived')),
      /conversation_archived/,
    );
    await core.conversations.submit(bi); // Existing admission remains retryable when archived.
    const list = await core.conversations.list({});
    await core.close();
    core = await openCore(f.root);
    assert.deepEqual(await core.conversations.list({}), list);
    assert.deepEqual(await core.pins.read({}), { revision: 1, conversationIds: [a.conversationId] });
    assert.deepEqual(await core.conversations.create({ conversationId: creationId }), {
      ...list.conversations.find(item => item.conversationId === creationId),
      project: null,
    });
    assert.deepEqual(
      outcomes(await core.conversations.snapshot({ conversationId: b.conversationId })),
      outcomes(bs),
    );
    assert.deepEqual(
      outcomes(await core.conversations.snapshot({ conversationId: c.conversationId })),
      outcomes(cs),
    );
    assert.equal(
      (await core.conversations.snapshot({ conversationId: a.conversationId })).progress.state,
      'awaiting_configuration',
    );
    assert.equal(f.calls.length, 3);
    await core.close();
    f.release();
    core = await openCore(f.root, { env: f.env });
    const recovered = await answered(core, a.conversationId);
    assert.deepEqual(outcomes(recovered)[0]?.outcome, { status: 'answered', answer: 'Answer: A HOLD' });
    assert.equal(f.calls.length, 4); // Only A replays; B/C committed results are reused.
    await core.conversations.update({ action: 'archive', conversationId: b.conversationId, archived: false });
    await core.conversations.submit(input(b.conversationId, 'B second'));
    await answered(core, b.conversationId);
    assert.deepEqual(
      f.calls
        .at(-1)!
        .messages.filter(item => item.role === 'user')
        .map(item => item.content),
      ['B independent', 'B second'],
    );
    assert.doesNotMatch(
      JSON.stringify(await core.conversations.snapshot({ conversationId: c.conversationId })),
      /A HOLD|B independent|B saved/,
    );
    const restored = await core.conversations.list({});
    await core.close();
    core = await openCore(f.root);
    assert.deepEqual(await core.conversations.list({}), restored);
    assert.equal(
      restored.conversations.find(item => item.conversationId === b.conversationId)?.archived,
      false,
    );
  } finally {
    await core.close();
    await f.close();
  }
});

test('the selection is core state: it survives reopen and refuses an unknown conversation', async () => {
  const f = await fixture();
  let core = await openCore(f.root);
  try {
    assert.equal((await core.conversations.list({})).selectedConversationId, null);
    const { conversationId } = await core.conversations.create({ conversationId: randomUUID() });
    assert.equal(await core.conversations.select({ conversationId }), null);
    await assert.rejects(core.conversations.select({ conversationId: randomUUID() }), /unknown_conversation/);
    await core.close();
    core = await openCore(f.root);
    assert.equal((await core.conversations.list({})).selectedConversationId, conversationId);
  } finally {
    await core.close();
    await f.close();
  }
});

test('native A/B answers with a withheld client reply close twice, release storage ownership and reopen without chat replay', {
  timeout: 15_000,
}, async () => {
  const f = await fixture();
  let core = await openCore(f.root, { env: f.env });
  let releaseAck!: () => void;
  const ackGate = new Promise<void>(done => {
    releaseAck = done;
  });
  let withheld: Promise<unknown> | undefined;
  try {
    const a = await core.root();
    const b = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const ai = input(a, 'A waiting for ACK'),
      bi = input(b, 'B commits before A timeout');
    let ackSettled = false;
    // The core commits normally. Only the client's admission reply is held, matching a lost reply.
    withheld = core.conversations.submit(ai).then(async reply => {
      await ackGate;
      ackSettled = true;
      return reply;
    });
    await until(() =>
      f.calls.some(call =>
        call.messages.some(message => message.role === 'user' && message.content === ai.message),
      ),
    );
    await core.conversations.submit(bi);
    const saved = [await answered(core, a), await answered(core, b)];
    assert.equal(ackSettled, false);
    for (const [index, request] of [ai, bi].entries()) {
      assert.deepEqual(outcomes(saved[index]!), [
        {
          requestId: request.requestId,
          message: request.message,
          durable: true,
          outcome: { status: 'answered', answer: 'Answer: ' + request.message },
        },
      ]);
    }
    const chatCalls = () =>
      f.calls.filter(call =>
        call.messages.some(
          message => message.role === 'user' && [ai.message, bi.message].includes(message.content),
        ),
      );
    assert.equal(chatCalls().length, 2);
    await core.close();
    await assert.rejects(stat(join(f.root, 'data', 'engine.lock')), { code: 'ENOENT' });
    assert.equal(ackSettled, false);
    releaseAck();
    await withheld;
    core = await openCore(f.root, { env: f.env });
    for (const [index, id] of [a, b].entries())
      assert.deepEqual(
        outcomes(await core.conversations.snapshot({ conversationId: id })),
        outcomes(saved[index]!),
      );
    await core.close();
    await assert.rejects(stat(join(f.root, 'data', 'engine.lock')), { code: 'ENOENT' });
    assert.equal(chatCalls().length, 2);
    const settledCalls = f.calls.length;
    core = await openCore(f.root);
    for (const [index, id] of [a, b].entries())
      assert.deepEqual(
        outcomes(await core.conversations.snapshot({ conversationId: id })),
        outcomes(saved[index]!),
      );
    await core.close();
    await assert.rejects(stat(join(f.root, 'data', 'engine.lock')), { code: 'ENOENT' });
    assert.equal(f.calls.length, settledCalls, 'keyless reads and close cannot dispatch any provider work');
  } finally {
    releaseAck();
    await withheld;
    await core.close();
    await f.close();
  }
});

test('an invalid persisted registry fails closed without replacing history or IDs', async () => {
  const f = await fixture();
  const core = await openCore(f.root);
  const root = await core.root();
  await core.close();
  const database = join(f.root, 'data', 'wivyn.sqlite');
  const token = defineDoc<{ conversations: [] }>({
    checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
    kind: 'wivyn.conversations',
    version: 1,
    scope: 'session',
    initial: () => ({ conversations: [] }),
  });
  const harness = await Harness.open(
    await openNodeSqliteStorage(database),
    { models: createModels(), registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  await harness.commit(async tx => {
    (await tx.doc(token)).conversations = [];
  }, BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  try {
    await assert.rejects(openCore(f.root));
    await assert.rejects(
      stat(join(f.root, 'data', 'engine.lock')),
      { code: 'ENOENT' },
      'a failed open releases the lock',
    );
    const reopened = await Harness.open(
      await openNodeSqliteStorage(database),
      { models: createModels(), registry: createRegistry() },
      BACKGROUND_CONTEXT,
    );
    assert.deepEqual(await reopened.snapshot(token, BACKGROUND_CONTEXT), { conversations: [] });
    const ledger = defineDoc<{ conversationId: string }>({
      checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
      kind: 'wivyn.admissions',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ conversationId: '' }),
    });
    assert.equal(
      (await reopened.snapshot(ledger, (await reopened.root(BACKGROUND_CONTEXT)).id, BACKGROUND_CONTEXT))
        ?.conversationId,
      root,
    );
    await reopened.close(BACKGROUND_CONTEXT);
  } finally {
    await f.close();
  }
});

test('two independently pending native tasks recover across reopen, including archived work, without replaying committed C', async () => {
  const f = await fixture();
  let core = await openCore(f.root, { env: f.env });
  try {
    const a = await core.root();
    const b = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const c = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
    const ai = input(a, 'A HOLD independently');
    const bi = input(b, 'B HOLD independently');
    await Promise.all([
      core.conversations.submit(ai),
      core.conversations.submit(bi),
      core.conversations.submit(input(c, 'C already committed')),
    ]);
    const cs = await answered(core, c);
    await until(() => f.calls.length === 3);
    await core.conversations.update({ action: 'archive', conversationId: a, archived: true });
    await core.close();
    core = await openCore(f.root);
    for (const conversationId of [a, b]) {
      const snapshot = await core.conversations.snapshot({ conversationId });
      assert.equal(outcomes(snapshot)[0]?.outcome.status, 'pending');
      assert.equal(snapshot.progress.state, 'awaiting_configuration');
    }
    assert.equal(f.calls.length, 3);
    await core.close();
    f.release();
    core = await openCore(f.root, { env: f.env });
    await Promise.all([core.conversations.submit(ai), core.conversations.submit(bi)]);
    for (const [conversationId, message] of [
      [a, ai.message],
      [b, bi.message],
    ] as const) {
      const result = await answered(core, conversationId);
      assert.equal(outcomes(result).length, 1);
      assert.deepEqual(outcomes(result)[0]?.outcome, { status: 'answered', answer: `Answer: ${message}` });
    }
    assert.deepEqual(outcomes(await core.conversations.snapshot({ conversationId: c })), outcomes(cs));
    assert.equal(f.calls.length, 5);
  } finally {
    await core.close();
    await f.close();
  }
});

test('the list says which conversations are working, and changes when one starts or stops', async () => {
  const f = await fixture();
  const core = await openCore(f.root, { env: f.env });
  try {
    const [a] = (await core.conversations.list({})).conversations;
    assert.ok(a);
    const b = await core.conversations.create({ conversationId: randomUUID() });
    assert.deepEqual((await core.conversations.list({})).working, []);
    await core.conversations.submit(input(a.conversationId, 'A HOLD'));
    await core.conversations.submit(input(b.conversationId, 'B quick'));
    await answered(core, b.conversationId);
    await until(async () => (await core.conversations.list({})).working.join() === a.conversationId);
    const events = core.events.length;
    f.release();
    await core.conversations.cancel({
      conversationId: a.conversationId,
      requestId: (await core.conversations.snapshot({ conversationId: a.conversationId })).turns[0]!
        .requestId,
    });
    await until(async () => (await core.conversations.list({})).working.length === 0);
    assert.ok(
      core.events
        .slice(events)
        .some(
          event =>
            event.module === 'conversations' &&
            (event.payload as { conversationId: string }).conversationId === a.conversationId,
        ),
    );
  } finally {
    await core.close();
    await f.close();
  }
});
