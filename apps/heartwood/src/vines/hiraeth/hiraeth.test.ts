import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/accord';
import { chunk, gateway, openHeartwood, settled, streamed } from '../../fixtures/heartwood.js';
import { localDay, memoryPaths, projectKey } from './paths.js';

const LESSON = 'Run pnpm verify before every commit.';

test('project memory written in one conversation reaches the next one in that project only, and leaves with hiraeth', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-'));
  const home = join(root, 'home');
  const systems: string[] = [];
  // Asked to remember, the model writes the lesson to the project memory file the prompt names; otherwise it answers.
  const model = await gateway((body, response) => {
    const system = JSON.stringify(body.messages.filter(message => message.role === 'system'));
    systems.push(system);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const asked = JSON.stringify(body.messages.at(-1)).includes('Remember the verify command');
    const target = /- ([^\s"]+\/projects\/[^\s"]+\/MEMORY\.md):/.exec(system)?.[1];
    if (asked && target) {
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'remember_1', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: target, content: `${LESSON}\n` }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    } else response.end(streamed('Done.'));
  });
  const heartwood = await openHeartwood(root, { env: model.env() });
  const one = await realpath(await mkdtemp(join(root, 'one-')));
  const two = await realpath(await mkdtemp(join(root, 'two-')));
  /** The system prompt of a new conversation's first request. */
  const firstPrompt = async (cwd: string | null, message = 'Hello.') => {
    const conversationId = randomUUID();
    await heartwood.conversations.create({ conversationId });
    if (cwd) await heartwood.conversations.update({ action: 'project', conversationId, cwd });
    const from = systems.length;
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
    await settled(heartwood, conversationId);
    return systems[from]!;
  };
  try {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'USER.md'), 'The owner prefers short answers.');
    await writeFile(join(home, 'MEMORY.md'), 'The owner keeps notes in Obsidian.');

    const a = await firstPrompt(one, 'Remember the verify command.');
    const paths = memoryPaths(home, one);
    assert.equal(paths.project, join(home, 'projects', projectKey(one), 'MEMORY.md'));
    assert.match(projectKey(one), /^one-[\w]+-[0-9a-f]{8}$/);
    assert.ok(a.includes(paths.project!) && a.includes(join(home, 'memory', `${localDay(new Date())}.md`)), 'the prompt names where each kind of memory goes');
    assert.equal(await readFile(paths.project!, 'utf8'), `${LESSON}\n`);

    const b = await firstPrompt(one);
    assert.match(b, /<user>\\nThe owner prefers short answers.\\n<\/user>/);
    assert.match(b, /<memory>\\nThe owner keeps notes in Obsidian.\\n<\/memory>/);
    assert.ok(b.includes('<project-memory>') && b.includes(LESSON), 'the same project brings its memory');

    const c = await firstPrompt(two);
    assert.ok(!c.includes('<project-memory>') && !c.includes(LESSON), 'another project does not');
    assert.ok(c.includes('<user>') && c.includes('<memory>'));
    assert.ok(!(await firstPrompt(null)).includes('/projects/'), 'outside a project there is no project memory');

    await heartwood.trellis.switch({ name: 'hiraeth', on: false });
    const off = await firstPrompt(one);
    for (const key of ['remembering', 'user', 'memory', 'project-memory']) assert.ok(!off.includes(`<${key}>`), `${key} leaves with hiraeth`);
    assert.ok(!off.includes(LESSON));
    assert.match(off, /I am Wivyn/, "Mien's sections stay");
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('a memory file over its limit is cut and names the file for the rest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-limit-'));
  const home = join(root, 'home');
  const systems: string[] = [];
  const model = await gateway((body, response) => {
    systems.push(JSON.stringify(body.messages.filter(message => message.role === 'system')));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Done.'));
  });
  try {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'USER.md'), `${'u'.repeat(8_000)}TAIL-USER`);
    await writeFile(join(home, 'MEMORY.md'), `${'m'.repeat(12_000)}TAIL-MEMORY`);
    const heartwood = await openHeartwood(root, { env: model.env() });
    try {
      const conversationId = await heartwood.root();
      await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Hello.' }));
      await settled(heartwood, conversationId);
      const [system] = systems;
      assert.ok(system);
      assert.ok(!system.includes('TAIL-USER') && !system.includes('TAIL-MEMORY'));
      assert.ok(system.includes(`[truncated: read ${join(home, 'USER.md')} for the rest]`));
      assert.ok(system.includes(`[truncated: read ${join(home, 'MEMORY.md')} for the rest]`));
    } finally { await heartwood.close(); }
  } finally { await model.close(); await rm(root, { recursive: true, force: true }); }
});
