import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { CompactionTask, type Conversation, type EntryRecord, type Harness } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { SubmissionSchema } from '@wivyn/protocol';
import { chunk, gateway, openCore, settled, streamed, until, type TestCore } from '../testing/core.js';
import { BACKGROUND_CONTEXT as context, defineModule, hook } from './module.js';

/**
 * B2-1 (WIVYN-123): what Pi Durable does with a `beforeCompact` hook that supplies its own summary, throws, or never
 * answers. The 0.3.0 blueprint (11.2) wants a module to strip `<inner>` from the summarized range and summarize it itself.
 */

type Behaviour = 'summary' | 'throw' | 'hang' | 'edit-throw';
type Seen = { reason: string; entries: readonly EntryRecord[]; messages: readonly Message[] };

const BUILT_IN = 'BUILT_IN_SUMMARY';
const OWN = 'SUMMARY_FROM_THE_HOOK';
const LONG = (tag: string) => `${tag} ${'context '.repeat(480)}`.slice(0, 3_900).trim();

async function fixture(behaviour: Behaviour, usage?: number) {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-compact-'));
  const seen: Seen[] = [];
  let release: () => void = () => {};
  let harness!: () => Harness;
  let resolve!: (conversationId: string) => Promise<Conversation>;
  const probe = defineModule(ctx => {
    harness = () => ctx.harness();
    resolve = id => ctx.use('conversations').resolve(id);
    return {
      name: 'probe',
      contributes: { 'conversations.input': async ({message}) => behaviour === 'edit-throw' && message.startsWith('FIRST') ? [{type:'text',text:'<inner>PROBE_PRIVATE</inner>'}] : [] },
      hooks: [hook(CompactionTask, {
        async beforeCompact(compaction) {
          seen.push(compaction);
          if (behaviour === 'edit-throw') {
            const native = await resolve((await ctx.use('conversations').idOf(compaction.entries[0]!.conversationId))!);
            for (const entry of compaction.entries.filter(entry => JSON.stringify(entry.model).includes('PROBE_PRIVATE'))) {
              const messages = (entry.model ?? []).map(message => message.role === 'user' && Array.isArray(message.content)
                ? {...message,content:message.content.map(block => block.type === 'text' ? {...block,text:block.text.replace(/<inner>[\s\S]*?<\/inner>/g,'')} : block)} : message);
              const submission = await native.submit({type:'write',entry:{kind:'probe.strip',edits:[{target:entry.id,action:'replace',messages}]}},context);
              assert.equal((await submission.wait(context)).status,'done');
            }
            assert.doesNotMatch(JSON.stringify((await native.context(context)).messages),/PROBE_PRIVATE/);
            throw new Error('deliberate_after_context_edit');
          }
          if (behaviour === 'throw') throw new Error('hook failed');
          if (behaviour === 'hang') await new Promise<void>(done => { release = done; });
          return behaviour === 'summary' ? { summary: OWN } : undefined;
        },
      })],
    };
  });
  let summarized = 0;
  const summarySources: string[] = [];
  const server = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (JSON.stringify(body.messages[0]).includes('context summarization assistant')) {
      summarized++;
      summarySources.push(JSON.stringify(body.messages));
      response.end(streamed(BUILT_IN));
      return;
    }
    // The third turn reports a prompt large enough to put the next request over the blocking threshold.
    const third = JSON.stringify(body.messages.at(-1)).includes('THIRD');
    const tokens = usage !== undefined && third ? usage : 10;
    response.end(chunk({ role: 'assistant', content: 'Noted.' }) + chunk({}, 'stop')
      + `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'small', choices: [], usage: { prompt_tokens: tokens, completion_tokens: 2, total_tokens: tokens + 2 } })}\n\n`
      + 'data: [DONE]\n\n');
  });
  const core = await openCore(root, { extra: [probe], off: ['title','pulse'] });
  await core.models.save({
    providers: [{ id: 'local', name: 'Local', baseUrl: `http://127.0.0.1:${server.port}/v1`, enabled: true, apiKey: 'synthetic', models: [
      { id: 'small', contextWindow: 8_192, maxTokens: 1_024, reasoning: false, images: false },
    ] }],
    defaultModel: { provider: 'local', modelId: 'small' },
    compaction: { enabled: true, thresholdPercent: 85 },
  });
  const conversationId = await core.root();
  const send = async (message: string) => {
    const requestId = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId, message }));
    return requestId;
  };
  return {
    core, conversationId, seen, send, harness, release: () => release(),
    summarized: () => summarized, summarySources,
    native: () => resolve(conversationId),
    async close() { release(); await core.close(); await server.close(); await rm(root, { recursive: true, force: true }); },
  };
}

/** Three long turns, so the oldest falls outside the 2,048 recent tokens a compaction keeps. */
async function history(core: TestCore, conversationId: string, send: (message: string) => Promise<string>) {
  for (const tag of ['FIRST', 'SECOND', 'THIRD']) { await send(LONG(tag)); await settled(core, conversationId); }
}

/** Run a manual compaction to its end and return the summary the model now reads, if one was placed. */
async function compact(native: Conversation, harness: Harness) {
  const taskId = await native.compact(undefined, context);
  const { outcome } = (await harness.waitForTask(taskId, context)).state as { outcome: { status: string; result?: { submissionId?: string } } };
  assert.equal(outcome.status, 'completed');
  if (outcome.result?.submissionId) await (await harness.submission(outcome.result.submissionId as never, context))!.wait(context);
  const { messages } = await native.context(context);
  return messages.map(message => JSON.stringify(message)).find(text => text.includes('<summary>'));
}

test('a summary from beforeCompact replaces the built-in one, and the hook sees the owner\'s turns verbatim', async () => {
  const run = await fixture('summary');
  try {
    await history(run.core, run.conversationId, run.send);
    const summary = await compact(await run.native(), run.harness());
    assert.ok(summary?.includes(OWN), 'the model reads the hook\'s summary');
    assert.equal(run.summarized(), 0, 'the built-in summarizer is never asked');
    const [seen] = run.seen;
    assert.equal(seen?.reason, 'manual');
    const sources = JSON.stringify(seen?.messages);
    assert.ok(sources.includes(LONG('FIRST')), 'the summarized messages hold the owner\'s turn as sent');
    assert.ok(seen!.entries.length > 0 && seen!.entries.some(entry => JSON.stringify(entry.model ?? []).includes('FIRST ')), 'and so do the entries');
  } finally { await run.close(); }
});

test('a beforeCompact hook that throws falls back to the built-in summary', async () => {
  const run = await fixture('throw');
  try {
    await history(run.core, run.conversationId, run.send);
    const summary = await compact(await run.native(), run.harness());
    assert.equal(run.seen.length, 1);
    assert.equal(run.summarized(), 1);
    assert.ok(summary?.includes(BUILT_IN));
  } finally { await run.close(); }
});

test('a beforeCompact hook that never answers holds the compaction, and a blocking one holds the turn, with no timeout', async () => {
  const run = await fixture('hang', 7_500);
  try {
    await history(run.core, run.conversationId, run.send);
    // The third turn reported 7,500 prompt tokens, over the 7,168 blocking threshold: the next request waits for a compaction.
    await run.send('FOURTH');
    await until(() => run.seen.length > 0, 'The blocking compaction never asked the hook.');
    assert.equal(run.seen[0]!.reason, 'threshold');
    await pause(1_500);
    const snapshot = await run.core.conversations.snapshot({ conversationId: run.conversationId });
    assert.equal(snapshot.turns.at(-1)?.status, 'pending', 'the turn still waits on the hook');
    assert.equal(run.summarized(), 0, 'nothing falls back to the built-in summary meanwhile');

    run.release();
    const done = await settled(run.core, run.conversationId);
    assert.notEqual(done.turns.at(-1)?.status, 'pending', 'once the hook answers, the compaction and the turn go on');
    assert.equal(run.summarized(), 1, 'a hook that answers undefined gets the built-in summary');
  } finally { await run.close(); }
});


test('ContextEdit inside beforeCompact does not sanitize the built-in summarizer pinned at the pre-hook tail', async () => {
  const run = await fixture('edit-throw');
  try {
    await history(run.core, run.conversationId, run.send);
    await compact(await run.native(), run.harness());
    assert.equal(run.summarized(),1);
    assert.match(run.summarySources[0]!,/PROBE_PRIVATE/);
  } finally {await run.close();}
});
