import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { chunk, gateway, openHeartwood, settled, streamed, until, type TestHeartwood } from '../../fixtures/heartwood.js';
import { localDay, memoryPaths } from '../hiraeth/paths.js';
import { NOTE_LIMITS, pointsOf, transcriptOf } from './notes.js';

const FACT = '我们把部署脚本放在 scripts/deploy.sh，发布前先跑 pnpm verify。';
const SUMMARY = 'SUMMARY-OF-THE-EARLIER-TURNS';
const missing = (file: string) => readFile(file, 'utf8').then(() => false, () => true);

/**
 * A conversation that is compacted on its third turn. The second answer is long and reports a request near the
 * gateway model's window, so the third turn compacts first: the first two turns are summarized away and the third
 * request carries the summary instead. `vesper` answers Vesper's model call; `prepare` runs before the first turn.
 * Today counts as reviewed already, so the daily review stays out of the way.
 */
async function compactedConversation(root: string, vesper: (response: ServerResponse) => void, prepare?: (heartwood: TestHeartwood) => Promise<void>) {
  const asked: string[] = [];
  const turns: string[] = [];
  const model = await gateway((body, response) => {
    const system = JSON.stringify(body.messages.filter(message => message.role === 'system'));
    if (system.includes('daily notes of Wivyn')) {
      asked.push(JSON.stringify(body.messages));
      vesper(response);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (system.includes('context summarization assistant')) {
      response.end(streamed(`## Goal\n${SUMMARY}`));
      return;
    }
    turns.push(JSON.stringify(body.messages));
    if (!JSON.stringify(body.messages.at(-1)).includes('全部讲一遍')) {
      response.end(streamed('好的。'));
      return;
    }
    const usage = { prompt_tokens: 30_000, completion_tokens: 100, total_tokens: 30_100 };
    response.end(chunk({ role: 'assistant', content: 'detail '.repeat(6_000) }) + `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n` + 'data: [DONE]\n\n');
  });
  await mkdir(join(root, 'home', 'vines', 'vesper'), { recursive: true });
  await writeFile(join(root, 'home', 'vines', 'vesper', 'state.json'), JSON.stringify({ lastDay: localDay(new Date()) }));
  const heartwood = await openHeartwood(root, { env: model.env() });
  try {
    await prepare?.(heartwood);
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'rename', conversationId, title: '发布流程' });
    for (const message of [FACT, '把细节全部讲一遍。', '继续。']) {
      await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
      const snapshot = await settled(heartwood, conversationId);
      assert.ok(snapshot.turns.every(turn => turn.status === 'answered'), 'every turn is answered');
    }
    return { heartwood, model, asked, last: turns.at(-1)! };
  } catch (error) { await heartwood.close(); await model.close(); throw error; }
}

/** The third turn ran after a completed compaction: its request has the summary, not the turns summarized away. */
function assertCompacted(last: string) {
  assert.ok(last.includes(SUMMARY), 'the compaction placed its summary');
  assert.ok(!last.includes('scripts/deploy.sh'), 'the first turn left the context');
}

test('before a compaction, Vesper adds what the earlier turns said to today\'s note, after what was there', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-'));
  const paths = memoryPaths(join(root, 'home'), undefined);
  const { heartwood, model, asked, last } = await compactedConversation(root, response => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('以下是要点：\n- 部署脚本是 scripts/deploy.sh\n- 发布前先跑 pnpm verify'));
  }, async () => {
    await mkdir(paths.notes, { recursive: true });
    await writeFile(paths.today, '# Today\n\n已经记下：周五发布。');
  });
  try {
    assertCompacted(last);
    await until(async () => (await readFile(paths.vesper, 'utf8').catch(() => '')).includes('- Noted'), 'Vesper did not finish.');
    assert.equal(asked.length, 1);
    assert.ok(asked[0]!.includes('scripts/deploy.sh') && asked[0]!.includes('周五发布'), 'Vesper reads the turns and today\'s note');
    assert.match(await readFile(paths.today, 'utf8'), /^# Today\n\n已经记下：周五发布。\n\n## \d\d:\d\d · 发布流程\n- 部署脚本是 scripts\/deploy\.sh\n- 发布前先跑 pnpm verify\n$/);
    assert.match(await readFile(paths.vesper, 'utf8'), /^# Vesper\n\n## \d{4}-\d\d-\d\d \d\d:\d\d · Before compacting "发布流程"\n- Noted 2 points in \d{4}-\d\d-\d\d\.md\.\n$/);
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('a failed Vesper call leaves the compaction alone and one section in VESPER.md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-failed-'));
  const paths = memoryPaths(join(root, 'home'), undefined);
  const { heartwood, model, last } = await compactedConversation(root, response => {
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'the notes model is down' } }));
  });
  try {
    assertCompacted(last);
    await until(async () => (await readFile(paths.vesper, 'utf8').catch(() => '')).includes('- Could not note'), 'Vesper did not log the failure.');
    assert.match(await readFile(paths.vesper, 'utf8'), /^# Vesper\n\n## [\d-]+ [\d:]+ · Before compacting "发布流程"\n- Could not note it: .+\n$/);
    assert.ok(await missing(paths.today), 'nothing reached the note');
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('switched off, Vesper writes nothing when a conversation is compacted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-vesper-off-'));
  const paths = memoryPaths(join(root, 'home'), undefined);
  const { heartwood, model, asked, last } = await compactedConversation(root, response => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('- should not be written'));
  }, async heartwood => {
    await heartwood.trellis.switch({ name: 'vesper', on: false });
    assert.equal((await heartwood.trellis.vines({})).find(vine => vine.name === 'vesper')?.status, 'off');
  });
  try {
    assertCompacted(last);
    assert.equal(asked.length, 0);
    assert.ok(await missing(paths.today) && await missing(paths.vesper));
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('the transcript keeps the newest messages, cuts long ones, and the reply gives cleaned points', () => {
  const at = { timestamp: 0 };
  const assistant = { role: 'assistant', api: 'openai-completions', provider: 'local', model: 'offline', usage: {}, stopReason: 'toolUse', ...at } as const;
  const transcript = transcriptOf([
    { role: 'user', content: 'old '.repeat(5_000), ...at },
    { role: 'user', content: 'Where is the deploy script?', ...at },
    { ...assistant, content: [{ type: 'thinking', thinking: 'secret reasoning' }, { type: 'text', text: 'Let me look.' }, { type: 'toolCall', id: '1', name: 'read', arguments: { path: 'scripts/deploy.sh' } }] },
    { role: 'toolResult', toolCallId: '1', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(5_000) }], isError: false, ...at },
  ] as Parameters<typeof transcriptOf>[0]);
  assert.ok(transcript.startsWith(`[Owner]: ${'old '.repeat(1_000)} […]\n\n[Owner]: Where is the deploy script?`), 'a long message is cut, not dropped');
  assert.ok(transcript.includes('[Wivyn]: Let me look.\n\n[Wivyn called read]: {"path":"scripts/deploy.sh"}'));
  assert.ok(transcript.includes(`[read returned]: ${'x'.repeat(NOTE_LIMITS.toolChars)} […]`));
  assert.ok(!transcript.includes('secret reasoning'));

  const many = Array.from({ length: 10 }, (_, index) => ({ role: 'user' as const, content: `${index} ${'y'.repeat(3_000)}`, ...at }));
  const newest = transcriptOf(many);
  assert.ok(newest.length <= NOTE_LIMITS.transcriptChars && newest.startsWith('[Owner]: 5 ') && newest.includes('[Owner]: 9 '), 'the oldest messages go first');

  assert.deepEqual(pointsOf('NOTHING'), []);
  assert.deepEqual(pointsOf('Points:\n- one\n* two\u0007\n3. three\nnot a point\n-   '), ['one', 'two', 'three']);
  assert.equal(pointsOf(`- ${'z'.repeat(1_000)}`)[0]!.length, NOTE_LIMITS.pointChars);
  assert.equal(pointsOf(Array.from({ length: 20 }, () => `- ${'p'.repeat(399)}`).join('\n')).length, 7);
});
