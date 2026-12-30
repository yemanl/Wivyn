import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SubmissionSchema } from '@wivyn/protocol';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { collectFilesRecursively, type WorkspaceFileEdit } from '../task/stage-sync.js';
import { TurnWorkspaceManager } from '../task/workspace.js';
import { openBlobStore } from './blobs.js';
import { inspectFileState } from './observe.js';

type Body = { messages: { role: string; content: unknown }[] };

test('changes captures per-turn baseline and post-state with 0755 mode, dotpaths, subagent attribution and bash-first tainting', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-changes-'));
  const project = join(root, 'project');
  const mockMount = join(root, 'mock-mount');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(mockMount, { recursive: true });
  await writeFile(join(project, 'run.sh'), '#!/bin/sh\necho v0\n', { mode: 0o755 });
  await chmod(join(project, 'run.sh'), 0o755);

  // H17: Deterministic mock workspace lease so change-attribution coverage never depends on host LayerFS binaries.
  t.mock.method(TurnWorkspaceManager.prototype, 'acquire', async ({ branch, projectCwd }: { branch: string; projectCwd: string }) => ({
    branch,
    workspaceHandle: `mock-${branch}`,
    mountPath: mockMount,
    projectCwd,
    warmStart: false,
    syncedFiles: 0,
    async finalize(applyCleanEdits: (edits: readonly WorkspaceFileEdit[]) => Promise<void>) {
      const files: string[] = [];
      await collectFilesRecursively(mockMount, mockMount, files);
      const edits: WorkspaceFileEdit[] = [];
      for (const relPath of files) {
        const abs = join(mockMount, relPath);
        const info = await lstat(abs);
        if (!info.isFile()) continue;
        edits.push({
          relPath,
          action: 'write',
          content: await readFile(abs),
          mode: info.mode & 0o777,
        });
      }
      if (edits.length > 0) await applyCleanEdits(edits);
      return {
        changedFiles: edits.map(e => e.relPath),
        mergedFiles: [],
        conflictFiles: [],
        conflictDetails: [],
      };
    },
    async release() {},
  }));
  t.mock.method(
    TurnWorkspaceManager.prototype,
    'isManagedMountPath',
    (cwd: string | null | undefined) => Boolean(cwd && (cwd === mockMount || cwd.startsWith(`${mockMount}/`))),
  );

  let spawnedAgentId = '';
  let waitStatusJson = '';

  const server = await gateway((body: Body, res) => {
    const lastUser = JSON.stringify([...body.messages].reverse().find(m => m.role === 'user') ?? '');
    const lastUserIdx = body.messages.map(m => m.role).lastIndexOf('user');
    const toolMsgs = body.messages.slice(lastUserIdx + 1).filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    // Turn 1: modify 0755 script twice in the same turn + create `.github/workflows/ci.yml`
    if (lastUser.includes('TURN_1_EDITS')) {
      if (!toolMsgs.length) {
        res.end(toolCalls(
          { id: 'c1', name: 'write', arguments: { path: 'run.sh', content: '#!/bin/sh\necho v1-mid\n' } },
          { id: 'c2', name: 'write', arguments: { path: '.github/workflows/ci.yml', content: 'name: CI\non: push\n' } },
        ));
      } else if (toolMsgs.length === 2) {
        res.end(toolCalls({ id: 'c3', name: 'edit', arguments: { path: 'run.sh', edits: [{ oldText: 'v1-mid', newText: 'v1-final' }] } }));
      } else {
        res.end(streamed('Turn 1 done.'));
      }
      return;
    }

    if (lastUser.includes('[Subagent ')) {
      res.end(streamed('Ack.'));
      return;
    }

    // Turn 2: `worker` subagent writes a file -> attributed to parent's rootRequestId!
    if (lastUser.includes('SUBAGENT_WRITE_TASK')) {
      if (!toolMsgs.length) {
        res.end(toolCalls({ id: 'sub_w', name: 'write', arguments: { path: '.gitignore', content: 'node_modules/\n' } }));
      } else {
        res.end(streamed('Subagent wrote .gitignore.'));
      }
      return;
    }
    if (lastUser.includes('Message Type: FINAL_ANSWER')) {
      const waitTool = [...body.messages].reverse().find(m => m.role === 'tool');
      if (waitTool && !waitStatusJson) {
        waitStatusJson = typeof waitTool.content === 'string' ? waitTool.content : JSON.stringify(waitTool.content);
      }
      res.end(streamed('Turn 2 done.'));
      return;
    }
    if (lastUser.includes('TURN_2_SUBAGENT')) {
      if (!toolMsgs.length) {
        res.end(toolCalls({
          id: 't_sub',
          name: 'spawn_agent',
          arguments: { task_name: 'gitignore_writer', message: 'SUBAGENT_WRITE_TASK' },
        }));
      } else if (toolMsgs.length === 1) {
        let agentPath: string | undefined;
        try {
          agentPath = (JSON.parse(String(toolMsgs[0]!.content)) as { agent_path?: string }).agent_path;
        } catch {
          agentPath = undefined;
        }
        if (agentPath) {
          spawnedAgentId = agentPath;
          res.end(toolCalls({
            id: 't_wait',
            name: 'wait_agent',
            arguments: {},
          }));
        } else {
          res.end(streamed('Subagent failed to start.'));
        }
      } else {
        waitStatusJson = String(toolMsgs[1]!.content);
        res.end(streamed('Turn 2 done.'));
      }
      return;
    }

    // Turn 3: `bash` runs BEFORE the first controlled `write` on `after-bash.txt`: the turn has unknown effects, but the
    // write's baseline is still the file as the write found it.
    if (lastUser.includes('TURN_3_BASH_FIRST')) {
      if (!toolMsgs.length) {
        res.end(toolCalls({ id: 'b1', name: 'bash', arguments: { command: 'echo shell > after-bash.txt' } }));
      } else if (toolMsgs.length === 1) {
        res.end(toolCalls({ id: 'w_after', name: 'write', arguments: { path: 'after-bash.txt', content: 'controlled\n' } }));
      } else {
        res.end(streamed('Turn 3 done.'));
      }
      return;
    }

    res.end(streamed('OK'));
  });

  const core = await openCore(root, { env: server.env() });
  try {
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

    const r1 = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r1, message: 'TURN_1_EDITS' }));
    await settled(core, convId);

    const r2 = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r2, message: 'TURN_2_SUBAGENT' }));
    await settled(core, convId);

    const r3 = randomUUID();
    await core.conversations.submit(SubmissionSchema.parse({ schemaVersion: 1, conversationId: convId, requestId: r3, message: 'TURN_3_BASH_FIRST' }));
    await settled(core, convId);

    // Assert subagent spawn, wait completion, and host `.gitignore` creation explicitly before checking aggregates.
    assert.equal(spawnedAgentId, '/root/gitignore_writer', 'shared subagent must spawn successfully');
    const waitParsed = JSON.parse(waitStatusJson) as { timed_out?: boolean };
    assert.equal(waitParsed.timed_out, false, 'subagent wait must complete cleanly');
    assert.equal(await readFile(join(project, '.gitignore'), 'utf8'), 'node_modules/\n');

    // Blobs live strictly in <dataDirectory>/modules/changes/blobs, never in home!
    await assert.rejects(stat(join(root, 'home', 'modules')), { code: 'ENOENT' });
    await stat(join(root, 'data', 'modules', 'changes', 'blobs'));

    const listed = await core.changes.list({ conversationId: convId });
    assert.equal(listed.turns.length, 3);

    // Turn 1 summary: `run.sh` modified (baseline kept from BEFORE `v1-mid`, postState is `v1-final`), `.github/workflows/ci.yml` created!
    const t1 = listed.turns.find(t => t.requestId === r1)!;
    assert.equal(t1.hasUnknownEffects, false);
    const runSh = t1.files.find(f => f.displayPath === 'run.sh')!;
    const ciYml = t1.files.find(f => f.displayPath === '.github/workflows/ci.yml')!;
    assert.equal(runSh.action, 'modified');
    assert.equal(runSh.incompleteBaseline, false);
    assert.equal(runSh.addedLines, 1);
    assert.equal(runSh.removedLines, 1);
    assert.equal(ciYml.action, 'created');
    assert.equal(ciYml.addedLines, 2);

    // Turn 2 summary: `.gitignore` created via `general` subagent attributed to `r2`!
    const t2 = listed.turns.find(t => t.requestId === r2)!;
    assert.equal(t2.files.length, 1);
    assert.equal(t2.files[0]!.displayPath, '.gitignore');
    assert.equal(t2.files[0]!.action, 'created');
    assert.equal(t2.files[0]!.viaSubagent, true);
    assert.equal(t2.files[0]!.incompleteBaseline, false);

    // Turn 3 summary: `bash` preceded `write` on `after-bash.txt`, so the turn has unknown effects; the baseline is complete.
    const t3 = listed.turns.find(t => t.requestId === r3)!;
    assert.equal(t3.hasUnknownEffects, true);
    assert.equal(t3.files[0]!.displayPath, 'after-bash.txt');
    assert.equal(t3.files[0]!.incompleteBaseline, false);
  } finally {
    await core.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('blob quotas, GC, symlinks, hardlinks and .git exclusion behave safely without truncating', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-blobs-'));
  try {
    const blobs = openBlobStore(() => join(root, 'changes'), { maxFileBytes: 64, maxTurnBytes: 100, maxTotalBytes: 200 });

    const regular = join(root, 'exec.sh');
    await writeFile(regular, '#!/bin/sh\necho hi\n', { mode: 0o755 });
    await chmod(regular, 0o755);
    const snap = await inspectFileState(regular, blobs, { storeBlob: true });
    assert.equal(snap.state.kind, 'file');
    assert.equal(snap.state.mode, 0o755);
    assert.ok(snap.state.blobHash);
    assert.deepEqual(await blobs.get(snap.state.blobHash), Buffer.from('#!/bin/sh\necho hi\n'));

    // Oversized file (> 64 bytes) records exact sha256 & size with blobHash: null (never truncated).
    const big = join(root, 'big.bin');
    const bigBuf = Buffer.alloc(128, 0x42);
    await writeFile(big, bigBuf);
    const bigSnap = await inspectFileState(big, blobs, { storeBlob: true });
    assert.equal(bigSnap.state.kind, 'file');
    assert.equal(bigSnap.state.size, 128);
    assert.equal(bigSnap.state.blobHash, null);

    // Symlink and hardlink are untrackable.
    const sym = join(root, 'sym.sh');
    await symlink(regular, sym);
    const symSnap = await inspectFileState(sym, blobs, { storeBlob: true });
    assert.deepEqual(symSnap.state, { kind: 'untrackable', reason: 'symlink' });

    const hard = join(root, 'hard.sh');
    await link(regular, hard);
    const hardSnap = await inspectFileState(hard, blobs, { storeBlob: true });
    assert.deepEqual(hardSnap.state, { kind: 'untrackable', reason: 'hardlink' });
    await rm(hard);

    // `.git/` internals are untrackable.
    const gitConfig = join(root, '.git', 'config');
    await mkdir(join(root, '.git'), { recursive: true });
    await writeFile(gitConfig, '[core]\n');
    const gitSnap = await inspectFileState(gitConfig, blobs, { storeBlob: true });
    assert.deepEqual(gitSnap.state, { kind: 'untrackable', reason: 'forbidden_path' });

    // GC keeps referenced blobs and deletes unreferenced ones.
    const orphan = await blobs.put(Buffer.from('orphan'));
    assert.equal(orphan.stored, true);
    const removed = await blobs.collectGarbage(new Set([snap.state.blobHash]));
    assert.equal(removed, 1);
    assert.equal(await blobs.get(orphan.sha256), null);
    assert.ok(await blobs.get(snap.state.blobHash));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
