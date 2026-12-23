import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gateway, openCore, settled, streamed } from './core.js';
import { outcomes } from './outcomes.js';

test('SIGKILL during generation resumes with the committed tool result and drains the follow-up once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-generation-'));
  const requestId = randomUUID();
  const calls: unknown[] = [];
  const model = await gateway(({ messages }, response) => {
    calls.push(messages.filter(message => message.role === 'tool'));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(calls.length === 1 ? 'Resumed.' : 'Follow-up.'));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [
        '--import', 'tsx', '--conditions=development', 'apps/core/src/testing/generation-crash.ts', root, requestId,
      ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 });
      let errors = '';
      child.stderr.on('data', chunk => { errors += chunk; });
      child.once('error', reject);
      child.once('close', (code, signal) =>
        signal === 'SIGKILL' ? resolve() : reject(new Error(`${code}: ${errors}`)),
      );
    });
    const core = await openCore(root, { env: model.env() });
    try {
      const conversationId = await core.root();
      const snapshot = await settled(core, conversationId);
      assert.deepEqual(outcomes(snapshot).map(turn => turn.outcome), [
        { status: 'answered', answer: 'Resumed.' },
        { status: 'answered', answer: 'Follow-up.' },
      ]);
      assert.match(JSON.stringify(calls[0]), /recorded/);
      await core.conversations.submit({ schemaVersion: 1, conversationId, requestId, message: 'Record once.' });
      assert.deepEqual((await settled(core, conversationId)).turns, snapshot.turns);
      assert.equal(calls.length, 2);
      assert.equal(await readFile(join(root, 'count'), 'utf8'), 'x');
    } finally {
      await core.close();
    }
  } finally {
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
