import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Conversation, EntryRecord, Harness } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed } from '../testing/core.js';
import { BACKGROUND_CONTEXT as context, defineModule } from './module.js';

/**
 * B2-2 (WIVYN-124): whether a `ContextEdit` can take one marked piece of text back out of an owner's turn after it
 * reached the model. The 0.3.0 blueprint (4.1) forgets a memory this way: every `<inner>` that cited it is rewritten.
 */

const INNER = '<inner id="n1">SECRET_NODE</inner>';
const FORGOTTEN = '<inner id="n1" forgotten />';
const LONG = (tag: string) => `${tag} ${'context '.repeat(480)}`.slice(0, 3_900).trim();

type Body = { messages: { role: string; content: unknown }[] };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-edit-'));
  let harness!: () => Harness;
  let resolve!: (conversationId: string) => Promise<Conversation>;
  let search!: (query: string) => Promise<{ sessions: unknown[] }>;
  // Adds the marked piece to the owner's messages that ask for it, as a 0.3.0 module would add its `<inner>`.
  const probe = defineModule(ctx => {
    harness = () => ctx.harness();
    resolve = id => ctx.use('conversations').resolve(id);
    search = query => ctx.use('memory').search(query);
    return {
      name: 'probe',
      contributes: { 'conversations.input': async ({ message }) => message.includes('REMEMBER') ? [{ type: 'text', text: INNER }] : [] },
    };
  });
  const bodies: Body[] = [];
  const server = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (JSON.stringify(body.messages[0]).includes('context summarization assistant')) {
      // The built-in summary repeats the secret when its source holds it, as a real summarizer might.
      response.end(streamed(JSON.stringify(body.messages).includes('SECRET_NODE') ? 'SUMMARY SECRET_NODE' : 'SUMMARY'));
      return;
    }
    bodies.push(structuredClone(body) as Body);
    response.end(streamed('Noted.'));
  });
  const open = () => openCore(root, { extra: [probe], off: ['title','pulse'] });
  let core = await open();
  await core.models.save({
    providers: [{ id: 'local', name: 'Local', baseUrl: `http://127.0.0.1:${server.port}/v1`, enabled: true, apiKey: 'synthetic', models: [
      { id: 'small', contextWindow: 8_192, maxTokens: 1_024, reasoning: false, images: false },
    ] }],
    defaultModel: { provider: 'local', modelId: 'small' },
    compaction: { enabled: true, thresholdPercent: 85 },
  });
  const conversationId = await core.root();
  return {
    bodies,
    conversationId,
    get core() { return core; },
    async reopen() { await core.close(); core = await open(); },
    async send(message: string) {
      await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
      await settled(core, conversationId);
    },
    native: () => resolve(conversationId),
    harness: () => harness(),
    search: (query: string) => search(query),
    async close() { await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); },
  };
}

const holds = (entry: EntryRecord) => JSON.stringify(entry.model ?? []).includes('SECRET_NODE');

/** The owner's message of `entry` with the marked piece rewritten and every other block as it was. */
function forget(entry: EntryRecord): Message[] {
  return (entry.model ?? []).map(message => message.role === 'user' && Array.isArray(message.content)
    ? { ...message, content: message.content.map(block => block.type === 'text' && block.text === INNER ? { ...block, text: FORGOTTEN } : block) }
    : message);
}

/** Append a write that carries only the edit, and wait until it is placed. */
async function edit(native: Conversation, entry: EntryRecord) {
  const submission = await native.submit({ type: 'write', entry: { kind: 'wivyn.forget', edits: [{ target: entry.id, action: 'replace', messages: forget(entry) }] } }, context);
  return (await submission.wait(context)).status;
}

test('a ContextEdit rewrites only the marked piece of an owner turn, durably, and the owner never saw it', async () => {
  const run = await fixture();
  try {
    await run.send('REMEMBER OWNER_TYPED_THIS');
    await run.send('Second turn.');
    const native = await run.native();
    const marked = (await native.context(context)).entries.find(holds)!;
    assert.ok(marked, 'the piece reached the owner\'s entry');
    assert.equal(marked.kind, 'pi.user');

    // Neither the transcript nor session_search ever held the piece: both read the message as the owner typed it.
    const typed = (await run.core.conversations.snapshot({ conversationId: run.conversationId })).items.find(item => item.type === 'message' && item.role === 'owner');
    assert.equal(typed?.type === 'message' && typed.text, 'REMEMBER OWNER_TYPED_THIS');
    assert.equal((await run.search('SECRET_NODE')).sessions.length, 0);
    assert.equal((await run.search('OWNER_TYPED_THIS')).sessions.length, 1);

    assert.equal(await edit(native, marked), 'done');
    await run.send('Third turn.');
    const after = JSON.stringify(run.bodies.at(-1)!.messages);
    assert.ok(!after.includes('SECRET_NODE'), 'the next request no longer holds the piece');
    assert.ok(after.includes('REMEMBER OWNER_TYPED_THIS') && after.includes(FORGOTTEN.replaceAll('"', '\\"')), 'the owner\'s text and the rewritten piece stay in place');

    // The edit changes an early message, so this one request misses the provider cache from there on.
    const previous = run.bodies.at(-2)!.messages;
    const breaks = previous.findIndex((message, at) => JSON.stringify(message) !== JSON.stringify(run.bodies.at(-1)!.messages[at]));
    assert.equal(breaks, previous.findIndex(message => JSON.stringify(message).includes('SECRET_NODE')));

    // The stored entry is immutable: the piece is still in the database, only the model context is edited.
    const view = await native.context(context);
    assert.ok(holds(view.entries.find(entry => entry.id === marked.id)!), 'the original entry keeps the piece on disk');
    assert.ok(!JSON.stringify(view.messages).includes('SECRET_NODE'));
    // The owner's transcript is unchanged by the edit and shows no row for it.
    const transcript = await run.core.conversations.snapshot({ conversationId: run.conversationId });
    assert.equal(transcript.items.filter(item => item.type === 'message' && item.role === 'owner').length, 3);

    await run.reopen();
    await run.send('After a restart.');
    assert.ok(!JSON.stringify(run.bodies.at(-1)!.messages).includes('SECRET_NODE'), 'the edit survives a restart');
  } finally { await run.close(); }
});

test('a ContextEdit cannot reach a turn a compaction already summarized', async () => {
  const run = await fixture();
  try {
    await run.send(`REMEMBER ${LONG('FIRST')}`);
    for (const tag of ['SECOND', 'THIRD']) await run.send(LONG(tag));
    const native = await run.native();
    const marked = (await native.context(context)).entries.find(holds)!;
    const taskId = await native.compact(undefined, context);
    const { outcome } = (await run.harness().waitForTask(taskId, context)).state as { outcome: { result?: { submissionId?: string } } };
    if (outcome.result?.submissionId) await (await run.harness().submission(outcome.result.submissionId as never, context))!.wait(context);
    const view = await native.context(context);
    assert.ok(!view.entries.some(entry => entry.id === marked.id), 'the marked turn is behind the compaction');

    // The edit is accepted and placed, but it targets an entry outside the context, so it changes nothing.
    assert.equal(await edit(native, marked), 'done');
    await run.send('Next.');
    const sent = JSON.stringify(run.bodies.at(-1)!.messages);
    assert.ok(sent.includes('SUMMARY SECRET_NODE'), 'the summary still carries the piece');
  } finally { await run.close(); }
});
