import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';

test('sidebar projects survive reopen, canonicalize folders and preserve history when removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-sidebar-'));
  const first = join(root, 'one', 'same-name'),
    second = join(root, 'two', 'same-name');
  await mkdir(first, { recursive: true });
  await mkdir(second, { recursive: true });
  const a = await realpath(first),
    b = await realpath(second);
  const alias = join(root, 'alias');
  await symlink(first, alias);
  let core = await openCore(root);
  try {
    // Existing conversations are discovered without an owner having to re-add their folders.
    const old = await core.conversations.create({ conversationId: randomUUID() });
    await core.conversations.update({ action: 'project', conversationId: old.conversationId, cwd: a });
    assert.deepEqual(
      (await core.conversations.list({})).projects.map(item => item.cwd),
      [a],
    );
    await core.conversations.project({ action: 'add', cwd: b });
    await core.conversations.project({ action: 'add', cwd: alias });
    assert.equal((await core.conversations.list({})).projects.length, 2);
    await core.conversations.project({ action: 'pin', cwd: b, pinned: true });
    const id = randomUUID();
    const created = await core.conversations.create({ conversationId: id, cwd: alias });
    assert.equal(created.project?.cwd, a);
    assert.deepEqual(await core.conversations.create({ conversationId: id, cwd: b }), created);
    await assert.rejects(
      core.conversations.create({ conversationId: randomUUID(), cwd: join(root, 'missing') }),
      /invalid_project/,
    );
    await assert.rejects(core.conversations.project({ action: 'add', cwd: 'relative' }), /invalid_input/);
    const pinned = (await core.conversations.list({})).projects;
    assert.equal(pinned[0]?.cwd, b, 'pinned projects sort first');
    const projectEvents = core.events.filter(event => event.event === 'projectsChanged').length;
    await core.conversations.select({ conversationId: id });
    const before = (await core.conversations.list({})).projects;
    assert.deepEqual(before, pinned, 'selecting a conversation does not reorder projects');
    assert.equal(
      core.events.filter(event => event.event === 'projectsChanged').length,
      projectEvents,
      'selecting a conversation does not announce project changes',
    );
    await core.conversations.update({
      action: 'rename',
      conversationId: id,
      title: 'Keep this conversation',
    });
    assert.deepEqual(
      (await core.conversations.list({})).projects,
      before,
      'metadata and background changes do not reorder projects',
    );
    await core.conversations.project({ action: 'remove', cwd: a });
    await core.conversations.update({ action: 'archive', conversationId: id, archived: true });
    const list = await core.conversations.list({});
    assert.deepEqual(
      list.projects.map(item => item.cwd),
      [b],
    );
    assert.equal(list.conversations.find(item => item.conversationId === id)?.project?.cwd, a);
    assert.ok((await stat(first)).isDirectory());
    const path = join(root, 'home', 'projects.json');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.ok(
      JSON.parse(await readFile(path, 'utf8')).some(
        (item: { cwd: string; hidden: boolean }) => item.cwd === a && item.hidden,
      ),
    );
    await core.close();
    core = await openCore(root);
    assert.deepEqual(await core.conversations.list({}), list);
    await core.conversations.select({ conversationId: id });
    assert.deepEqual(
      (await core.conversations.list({})).projects.map(item => item.cwd),
      [b],
      'opening history does not restore a removed entry',
    );
    await core.conversations.update({ action: 'archive', conversationId: id, archived: false });
    assert.equal(
      (await core.conversations.list({})).conversations.find(item => item.conversationId === id)?.archived,
      false,
    );
    await core.conversations.project({ action: 'add', cwd: a });
    assert.equal((await core.conversations.list({})).projects.length, 2);
    assert.ok(core.events.some(event => event.event === 'projectsChanged'));
    await writeFile(path, 'broken json');
    await assert.rejects(core.conversations.project({ action: 'add', cwd: b }));
    assert.equal(
      await readFile(path, 'utf8'),
      'broken json',
      'invalid project state is never silently overwritten',
    );
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('selecting conversations across unpinned projects keeps their sidebar order stable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-project-order-'));
  await mkdir(join(root, 'alpha'), { recursive: true });
  await mkdir(join(root, 'beta'), { recursive: true });
  const a = await realpath(join(root, 'alpha'));
  const b = await realpath(join(root, 'beta'));
  const core = await openCore(root);
  try {
    await core.conversations.project({ action: 'add', cwd: a });
    await core.conversations.project({ action: 'add', cwd: b });
    const alpha = await core.conversations.create({ conversationId: randomUUID(), cwd: a });
    const beta = await core.conversations.create({ conversationId: randomUUID(), cwd: b });
    assert.equal(alpha.project?.cwd, a);
    assert.equal(beta.project?.cwd, b);
    const initial = (await core.conversations.list({})).projects;
    assert.deepEqual(initial.map(item => item.cwd).sort(), [a, b].sort());
    assert.ok(initial.every(item => !item.pinned));
    const projectEvents = core.events.filter(event => event.event === 'projectsChanged').length;
    for (const conversationId of [
      alpha.conversationId,
      beta.conversationId,
      alpha.conversationId,
      beta.conversationId,
    ]) {
      await core.conversations.select({ conversationId });
      const list = await core.conversations.list({});
      assert.deepEqual(list.projects, initial, 'selecting a conversation never reorders projects');
      assert.equal(list.selectedConversationId, conversationId);
    }
    assert.equal(
      core.events.filter(event => event.event === 'projectsChanged').length,
      projectEvents,
      'selecting conversations never emits projectsChanged',
    );
  } finally {
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('project-bound creation runs tools in that directory from the first turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-project-create-'));
  const project = join(root, 'project');
  await mkdir(project);
  await writeFile(join(project, 'AGENTS.md'), 'SIDEBAR_PROJECT_INSTRUCTIONS');
  let calls = 0;
  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (++calls === 1) {
      assert.match(JSON.stringify(body.messages), /SIDEBAR_PROJECT_INSTRUCTIONS/);
      response.end(
        toolCalls({ id: 'create_marker', name: 'bash', arguments: { command: 'pwd > marker.txt' } }),
      );
    } else response.end(streamed('Created marker.'));
  });
  const core = await openCore(root, { env: model.env() });
  try {
    const { conversationId } = await core.conversations.create({
      conversationId: randomUUID(),
      cwd: project,
    });
    await core.conversations.submit(
      SubmissionSchema.parse({
        schemaVersion: 1,
        conversationId,
        requestId: randomUUID(),
        message: 'Write the working directory.',
      }),
    );
    assert.equal((await settled(core, conversationId)).turns[0]?.status, 'answered');
    assert.equal((await readFile(join(project, 'marker.txt'), 'utf8')).trim(), await realpath(project));
    await assert.rejects(stat(join(root, 'home', 'marker.txt')), { code: 'ENOENT' });
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
