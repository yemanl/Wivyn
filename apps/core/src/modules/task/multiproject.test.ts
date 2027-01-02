import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { testGateway, textOf, turnToolsOf } from './r1-fixes-fixtures.js';

test('parallel projects isolate tools, project instructions, rewind and verification, and promotion survives restart', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-projects-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = join(root, 'a');
  const b = join(root, 'b');
  const c = join(root, 'c');
  for (const dir of [a, b, c]) {
    await mkdir(dir);
    await writeFile(join(dir, 'AGENTS.md'), 'RULE_' + dir.slice(-1));
  }
  await symlink(b, join(root, 'alias'));
  await writeFile(join(a, 'check.mjs'), 'process.exit(0)');
  const systems = new Map<string, string>();
  let report = false;
  let retainedHistory = false;
  let parent = 0;
  const server = await testGateway((body, response) => {
    const messages = body.messages;
    const last = textOf([...messages].reverse().find(m => m.role === 'user')?.content);
    const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n');
    const count = turnToolsOf(messages).length;
    if (system.includes('/root/build_b') || system.includes('/root/build_c')) {
      const tag = system.includes('/root/build_b') ? 'b' : 'c';
      systems.set(tag, system);
      if (last.includes('NEXT_STEP')) {
        retainedHistory = messages.some(m => m.role === 'assistant' && textOf(m.content).includes('DONE_b'));
        if (!count) return void response.end(toolCalls({
          id: 'post_restart', name: 'bash', arguments: { command: 'pwd > restarted.txt' },
        }));
        return void response.end(streamed('AFTER_PROMOTION'));
      }
      if (!count) return void response.end(toolCalls({
        id: 'write_' + tag,
        name: 'apply_patch',
        arguments: { patch: `*** Begin Patch\n*** Add File: same.txt\n+${tag}\n*** End Patch` },
      }));
      if (count === 1) return void response.end(toolCalls({ id: 'shell_' + tag, name: 'bash', arguments: { command: 'pwd > cwd.txt' } }));
      return void response.end(streamed('DONE_' + tag));
    }
    if (JSON.stringify(messages).includes('AFTER_PROMOTION')) report = true;
    if (++parent === 1) return void response.end(toolCalls({ id: 'check', name: 'bash', arguments: { command: 'node check.mjs' } }));
    if (parent === 2) return void response.end(toolCalls(
      { id: 'b', name: 'spawn_agent', arguments: { task_name: 'build_b', message: 'WORK_B', working_dir: join(root, 'alias'), fork_turns: 'none' } },
      { id: 'c', name: 'spawn_agent', arguments: { task_name: 'build_c', message: 'WORK_C', working_dir: c } },
    ));
    return void response.end(streamed('Parent done.'));
  });
  t.after(() => server.close());
  let ctx!: ModuleContext;
  const start = () => openCore(root, { env: server.env(), extra: [
    defineModule(context => { ctx = context; return { name: 'capture-projects' }; }),
  ] });
  let core = await start();
  t.after(() => core.close());
  const owner = await core.root();
  await core.conversations.update({ action: 'project', conversationId: owner, cwd: a });
  const requestId = randomUUID();
  await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: owner, requestId, message: 'Verify then delegate' }));
  const tasks = () => ctx.use('task').listTasks(owner);
  await until(() => tasks().filter(row => row.status === 'completed').length === 2, 'project agents did not finish');
  await settled(core, owner);
  for (const [tag, dir] of [['b', b], ['c', c]] as const) {
    assert.equal((await readFile(join(dir, 'same.txt'), 'utf8')).trim(), tag);
    assert.equal((await readFile(join(dir, 'cwd.txt'), 'utf8')).trim(), dir);
    assert.ok(systems.get(tag)?.includes('RULE_' + tag));
    assert.ok(!systems.get(tag)?.includes('RULE_a'));
    assert.equal(tasks().find(task => task.taskName === 'build_' + tag)?.workingDir, dir);
  }
  await assert.rejects(readFile(join(a, 'same.txt')), { code: 'ENOENT' });
  const changes = ctx.use('task').listSharedFileChangesByRequest(owner, requestId);
  for (const dir of [b, c]) assert.ok(changes.some(change => change.filePath === join(dir, 'same.txt')));
  const evidence = await ctx.use('conversations').completionEvidence(owner, requestId);
  assert.equal(evidence?.staleVerification, false);
  assert.deepEqual(evidence?.filesEdited, []);
  assert.ok(!(await ctx.use('changes').turns(owner)).some(turn => turn.files.length));
  const conversationId = tasks().find(row => row.workingDir === b)!.childConversationId!;
  const before = await settled(core, conversationId);
  const childChanges = await ctx.use('changes').turns(conversationId);
  assert.ok(childChanges.some(turn => turn.files.some(file => file.path === join(b, 'same.txt'))));
  assert.ok(childChanges.every(turn => turn.files.every(file => !file.path.startsWith(c + '/'))));
  assert.equal((await core.conversations.list({})).conversations.length, 1);
  const bindings = () => core.task.projects({ ownerConversationId: owner });
  assert.equal((await bindings()).find(item => item.workingDir === b)?.promoted, false);
  const first = await core.task.promote({ conversationId });
  assert.equal(first.project?.cwd, b);
  assert.equal(first.promoted, true);
  assert.deepEqual(await core.task.promote({ conversationId }), first);
  await core.conversations.select({ conversationId });
  await core.close();
  core = await start();
  const list = await core.conversations.list({});
  assert.equal(list.selectedConversationId, conversationId);
  assert.equal(list.conversations.length, 2);
  assert.equal(list.conversations.find(item => item.conversationId === conversationId)?.project?.cwd, b);
  assert.equal(tasks().find(task => task.promoted)?.workingDir, b);
  assert.equal((await bindings()).find(item => item.promoted)?.conversationId, conversationId);
  assert.deepEqual((await settled(core, conversationId)).turns, before.turns);
  const next = SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'NEXT_STEP' });
  await core.conversations.submit(next);
  await core.conversations.submit(next);
  await until(() => report, 'promoted answer never reached parent');
  assert.equal(retainedHistory, true);
  assert.equal((await readFile(join(b, 'restarted.txt'), 'utf8')).trim(), b);
  assert.equal(tasks().find(task => task.promoted)?.turnCount, 2);
  assert.ok((await settled(core, conversationId)).turns.some(turn => turn.requestId === next.requestId));
});

test('working_dir rejects missing paths, files and relative paths before reserving an agent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-invalid-cwd-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'file');
  await writeFile(file, '');
  const errors: string[] = [];
  const server = await testGateway((body, response) => {
    const results = turnToolsOf(body.messages);
    if (!results.length) {
      return void response.end(toolCalls(...[join(root, 'missing'), file, '.'].map((path, i) => ({
        id: 'bad_' + i, name: 'spawn_agent', arguments: { task_name: 'invalid_' + i, working_dir: path, message: 'Inspect' },
      }))));
    }
    errors.push(...results.map(result => textOf(result.content)));
    response.end(streamed('No work started.'));
  });
  t.after(() => server.close());
  let ctx!: ModuleContext;
  const core = await openCore(root, { env: server.env(), extra: [
    defineModule(context => { ctx = context; return { name: 'invalid-cwd' }; }),
  ] });
  t.after(() => core.close());
  const conversationId = await core.root();
  await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: 'Inspect directories' }));
  await settled(core, conversationId);
  assert.equal(errors.filter(error => error.includes('working_dir')).length, 3);
  assert.deepEqual(ctx.use('task').listTasks(conversationId), []);
  await assert.rejects(core.task.promote({ conversationId }), /unknown_conversation/);
});
