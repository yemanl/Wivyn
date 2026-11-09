import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorCode, SubmissionSchema } from '@wivyn/accord';
import { chunk, gateway, openHeartwood, settled, streamed, until } from '../../fixtures/heartwood.js';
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
  let heartwood = await openHeartwood(root, { env: model.env() });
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

    await heartwood.close();
    heartwood = await openHeartwood(root, { env: model.env(), off: ['title', 'hiraeth'] });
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

test('session_search finds what was said in an earlier conversation, not in the one asking, and survives a rebuilt index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-sessions-'));
  // Asked where the deploy script is, the model searches past conversations once and then answers.
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const asking = JSON.stringify(body.messages.at(-1)).includes('部署脚本在哪');
    if (asking) response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'search_1', type: 'function', function: { name: 'session_search', arguments: JSON.stringify({ query: '部署脚本' }) } }] }) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
    else response.end(streamed('好的，记下了。'));
  });
  let heartwood = await openHeartwood(root, { env: model.env() });
  const send = async (conversationId: string, message: string) => {
    await heartwood.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message }));
    return settled(heartwood, conversationId);
  };
  try {
    const earlier = await heartwood.root();
    await heartwood.conversations.update({ action: 'rename', conversationId: earlier, title: '发布流程' });
    await send(earlier, '我们把部署脚本放在 scripts/deploy.sh，记住它。');

    const later = randomUUID();
    await heartwood.conversations.create({ conversationId: later });
    const snapshot = await send(later, '部署脚本在哪？');
    const call = snapshot.items.find(item => item.type === 'tool' && item.name === 'session_search');
    assert.ok(call?.type === 'tool' && call.status === 'done');
    assert.match(call.output, /^发布流程 · .+ · owner\n {2}我们把部署脚本放在 scripts\/deploy\.sh/);
    assert.ok(!call.output.includes('部署脚本在哪'), 'the asking conversation is left out');

    const found = await heartwood.hiraeth.search({ query: '部署脚本' });
    assert.deepEqual(found.sessions.map(hit => hit.conversationId).sort(), [earlier, later].sort(), 'the window searches every conversation');

    // With the core closed the index can be deleted; the next start rebuilds it and finds the same.
    await heartwood.close();
    await rm(join(root, 'home', 'vines', 'hiraeth', 'index.sqlite'));
    heartwood = await openHeartwood(root, { env: model.env() });
    assert.deepEqual(await heartwood.hiraeth.search({ query: '部署脚本' }), found);
  } finally { await heartwood.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('the page reads, writes and removes memory files only, never through a link, and hears every change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-hiraeth-files-'));
  const home = join(root, 'home');
  const heartwood = await openHeartwood(root);
  const changed = () => heartwood.events.filter(event => event.vine === 'hiraeth' && event.event === 'changed').length;
  const refused = (code: string) => (error: unknown) => errorCode(error) === code;
  try {
    const project = await realpath(await mkdtemp(join(root, 'site-')));
    const conversationId = await heartwood.root();
    await heartwood.conversations.update({ action: 'project', conversationId, cwd: project });
    const projectMemory = memoryPaths(home, project).project!;

    // Before anything is written, the curated files and the project's memory are offered, empty.
    const first = (await heartwood.hiraeth.files({})).files;
    assert.deepEqual(first.map(file => [file.kind, file.name, file.modified]), [['user', 'USER.md', null], ['memory', 'MEMORY.md', null], ['project', projectKey(project), null], ['vesper', 'VESPER.md', null]]);
    assert.equal(first[2]!.project, project);

    let seen = changed();
    await heartwood.hiraeth.write({ path: projectMemory, text: '先跑 pnpm verify。\n' });
    await until(() => changed() > seen, 'No changed event for a write.');
    assert.equal((await heartwood.hiraeth.read({ path: projectMemory })).text, '先跑 pnpm verify。\n');
    const day = join(home, 'memory', '2026-11-07.md');
    await heartwood.hiraeth.write({ path: day, text: '# 2026-11-07\n' });
    const listed = (await heartwood.hiraeth.files({})).files;
    assert.deepEqual(listed.map(file => file.name), ['USER.md', 'MEMORY.md', projectKey(project), '2026-11-07', 'VESPER.md']);
    assert.ok(listed[2]!.size > 0 && listed[2]!.modified);

    // A change by any other program is heard too.
    seen = changed();
    await writeFile(join(home, 'MEMORY.md'), 'Edited in another editor.');
    await until(() => changed() > seen, 'No changed event for an outside edit.');
    seen = changed();
    await heartwood.hiraeth.remove({ path: day });
    await until(() => changed() > seen, 'No changed event for a removal.');
    assert.ok(!(await heartwood.hiraeth.files({})).files.some(file => file.kind === 'note'));

    // Any other path, `..`, a relative path and links are refused.
    await writeFile(join(home, 'config.json'), '{"secret":"x"}');
    for (const path of [join(home, 'config.json'), join(home, 'memory', '..', 'config.json'), join(home, 'memory', 'notes.md'), 'USER.md', join(home, 'projects', '.hidden', 'MEMORY.md'), join(root, 'USER.md')]) {
      await assert.rejects(heartwood.hiraeth.read({ path }), refused('not_memory_file'), path);
      await assert.rejects(heartwood.hiraeth.write({ path, text: 'x' }), refused('not_memory_file'), path);
    }
    await symlink(join(home, 'config.json'), join(home, 'USER.md'));
    await assert.rejects(heartwood.hiraeth.read({ path: join(home, 'USER.md') }), refused('symbolic_link'));
    await assert.rejects(heartwood.hiraeth.write({ path: join(home, 'USER.md'), text: 'x' }), refused('symbolic_link'));
    await assert.rejects(heartwood.hiraeth.remove({ path: join(home, 'USER.md') }), refused('symbolic_link'));
    await mkdir(join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), join(home, 'projects', 'linked-0a1b2c3d'));
    await assert.rejects(heartwood.hiraeth.write({ path: join(home, 'projects', 'linked-0a1b2c3d', 'MEMORY.md'), text: 'x' }), refused('symbolic_link'));
    assert.equal(await readFile(join(home, 'config.json'), 'utf8'), '{"secret":"x"}');
    assert.ok(!(await heartwood.hiraeth.files({})).files.some(file => file.name === 'linked-0a1b2c3d'), 'a linked folder is not listed');
  } finally { await heartwood.close(); await rm(root, { recursive: true, force: true }); }
});
