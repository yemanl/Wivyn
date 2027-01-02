import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { SubmissionSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { openCore, settled, streamed, toolCalls, until } from '../../testing/core.js';
import { testGateway, textOf, turnToolsOf } from './r1-fixes-fixtures.js';
import {
  cleanupOrphanWorktrees,
  cleanupWorktreeSafely,
  createIsolatedWorktree,
  inspectWorktree,
  resolveGitWorktreeSource,
  worktreePathForAgent,
  worktreesRootOf,
} from './worktree.js';

const execFile = promisify(execFileCb);

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFile('git', [...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Wivyn Test',
      GIT_AUTHOR_EMAIL: 'test@wivyn.local',
      GIT_COMMITTER_NAME: 'Wivyn Test',
      GIT_COMMITTER_EMAIL: 'test@wivyn.local',
      GIT_TERMINAL_PROMPT: '0',
    },
  });
  return String(stdout).trim();
}

async function initGitRepo(dir: string, files: Record<string, string> = {}): Promise<string> {
  await mkdir(dir, { recursive: true });
  await git(dir, ['init']);
  await git(dir, ['config', 'user.name', 'Wivyn Test']);
  await git(dir, ['config', 'user.email', 'test@wivyn.local']);
  const entries = Object.entries(files);
  if (entries.length === 0) {
    await writeFile(join(dir, 'shared.txt'), 'base\n');
  } else {
    for (const [rel, content] of entries) {
      const full = join(dir, rel);
      await mkdir(join(full, '..'), { recursive: true });
      await writeFile(full, content);
    }
  }
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-m', 'initial commit']);
  return await realpath(dir);
}

async function exists(path: string): Promise<boolean> {
  return Boolean(await lstat(path).catch(() => null));
}

test('worktree helper: validates Git repos, clones caches via APFS CoW with safe degradation, and preserves dirty/new-commit worktrees', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-wt-unit-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const nonGit = join(root, 'not-git');
  await mkdir(nonGit, { recursive: true });
  await assert.rejects(resolveGitWorktreeSource(nonGit), /requires a Git repository/);

  const unbornRepo = join(root, 'unborn');
  await mkdir(unbornRepo, { recursive: true });
  await git(unbornRepo, ['init']);
  await assert.rejects(resolveGitWorktreeSource(unbornRepo), /requires at least one commit/);

  const repo = await initGitRepo(join(root, 'repo'), {
    'shared.txt': 'base\n',
    'packages/sub/file.txt': 'sub\n',
  });
  // Intentionally omit .gitignore for node_modules/.build/target to verify clean detection ignores
  // untouched CoW-cloned cache directories as well.
  await mkdir(join(repo, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'pkg', 'index.js'), 'export const v = 1;\n');
  await mkdir(join(repo, '.build'), { recursive: true });
  await writeFile(join(repo, '.build', 'artifact.bin'), 'build-cache');
  await mkdir(join(repo, 'target'), { recursive: true });
  await writeFile(join(repo, 'target', 'out.bin'), 'rust-cache');
  // Symlinked cache dir inside subdir must be skipped safely.
  await symlink(join(repo, 'node_modules'), join(repo, 'packages', 'sub', 'node_modules'));

  const moduleDir = join(root, 'module');

  // 1. Real CoW clone on macOS (or skipped on non-darwin) + subdir workingDir mapping.
  const wt1 = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'agent-cow',
    targetDir: join(repo, 'packages', 'sub'),
  });
  assert.equal(wt1.sourceRepoDir, repo);
  assert.equal(wt1.workingDir, join(wt1.worktreePath, 'packages', 'sub'));
  if (process.platform === 'darwin') {
    assert.deepEqual(wt1.clonedDirs.sort(), ['.build', 'node_modules', 'target']);
    assert.equal(
      await readFile(join(wt1.worktreePath, 'node_modules', 'pkg', 'index.js'), 'utf8'),
      'export const v = 1;\n',
    );
    // Verify copy-on-write isolation: modifying worktree copy must NOT mutate source repo copy.
    await writeFile(join(wt1.worktreePath, 'node_modules', 'pkg', 'index.js'), 'export const v = 999;\n');
    assert.equal(
      await readFile(join(repo, 'node_modules', 'pkg', 'index.js'), 'utf8'),
      'export const v = 1;\n',
    );
  }

  // Clean worktree (only untouched/cloned caches) -> auto removed + pruned.
  const cleaned1 = await cleanupWorktreeSafely({
    sourceRepoDir: wt1.sourceRepoDir,
    worktreePath: wt1.worktreePath,
    baseHead: wt1.baseHead,
    clonedDirs: wt1.clonedDirs,
  });
  assert.equal(cleaned1.action, 'cleaned');
  assert.equal(await exists(wt1.worktreePath), false);
  const wtListAfterClean = await git(repo, ['worktree', 'list', '--porcelain']);
  assert.equal(wtListAfterClean.includes(wt1.worktreePath), false);

  // 2. CoW degradation when cp -cR throws (EXDEV / non-APFS) or non-darwin platform.
  const wtDegraded = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'agent-degraded',
    targetDir: repo,
    options: {
      platform: 'darwin',
      cowCopy: async (_src, dest) => {
        await mkdir(dest, { recursive: true });
        await writeFile(join(dest, 'partial'), 'partial');
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      },
    },
  });
  assert.deepEqual(wtDegraded.clonedDirs, []);
  assert.deepEqual(wtDegraded.skippedCowDirs.sort(), ['.build', 'node_modules', 'target']);
  assert.equal(await exists(join(wtDegraded.worktreePath, 'node_modules')), false);

  const wtLinux = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'agent-linux',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  assert.deepEqual(wtLinux.clonedDirs, []);
  assert.deepEqual(wtLinux.skippedCowDirs.sort(), ['.build', 'node_modules', 'target']);

  // 3. Uncommitted changes -> retained with notice.
  await writeFile(join(wtDegraded.worktreePath, 'shared.txt'), 'modified-uncommitted\n');
  const retainedDirty = await cleanupWorktreeSafely({
    sourceRepoDir: wtDegraded.sourceRepoDir,
    worktreePath: wtDegraded.worktreePath,
    baseHead: wtDegraded.baseHead,
    clonedDirs: wtDegraded.clonedDirs,
  });
  assert.equal(retainedDirty.action, 'retained');
  assert.equal(retainedDirty.inspection.hasUncommittedChanges, true);
  assert.match(retainedDirty.notice, /Worktree retained/);
  assert.equal(await exists(wtDegraded.worktreePath), true);

  // 4. New commit on detached HEAD -> retained with commit count notice.
  await writeFile(join(wtLinux.worktreePath, 'committed.txt'), 'new commit\n');
  await git(wtLinux.worktreePath, ['add', 'committed.txt']);
  await git(wtLinux.worktreePath, ['commit', '-m', 'subagent commit']);
  const retainedCommit = await cleanupWorktreeSafely({
    sourceRepoDir: wtLinux.sourceRepoDir,
    worktreePath: wtLinux.worktreePath,
    baseHead: wtLinux.baseHead,
    clonedDirs: wtLinux.clonedDirs,
  });
  assert.equal(retainedCommit.action, 'retained');
  assert.equal(retainedCommit.inspection.hasNewCommits, true);
  assert.equal(retainedCommit.inspection.commitsAhead, 1);
  assert.match(retainedCommit.notice, /1 new commit/);
  assert.equal(await exists(wtLinux.worktreePath), true);

  // 5. Orphan cleanup: cleans provably clean orphan & empty dir, preserves dirty orphan & dangling-commit orphan.
  const orphanClean = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'orphan-clean',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  const orphanDirty = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'orphan-dirty',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  await writeFile(join(orphanDirty.worktreePath, 'unsaved.txt'), 'keep me\n');

  const orphanCommit = await createIsolatedWorktree({
    moduleDirectory: moduleDir,
    agentId: 'orphan-commit',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  await writeFile(join(orphanCommit.worktreePath, 'dangling.txt'), 'dangling\n');
  await git(orphanCommit.worktreePath, ['add', 'dangling.txt']);
  await git(orphanCommit.worktreePath, ['commit', '-m', 'dangling orphan commit']);

  const emptyOrphan = join(worktreesRootOf(moduleDir), 'orphan-empty');
  await mkdir(emptyOrphan, { recursive: true });

  const orphanResult = await cleanupOrphanWorktrees({
    moduleDirectory: moduleDir,
    knownAgentIds: new Set(['agent-degraded', 'agent-linux']),
  });
  assert.ok(orphanResult.cleaned.some(p => p.endsWith('orphan-clean')));
  assert.ok(orphanResult.cleaned.some(p => p.endsWith('orphan-empty')));
  assert.ok(orphanResult.retained.some(p => p.endsWith('orphan-dirty')));
  assert.ok(orphanResult.retained.some(p => p.endsWith('orphan-commit')));
  assert.equal(await exists(orphanClean.worktreePath), false);
  assert.equal(await exists(emptyOrphan), false);
  assert.equal(await exists(orphanDirty.worktreePath), true);
  assert.equal(await exists(orphanCommit.worktreePath), true);
  // Known rows untouched by orphan sweep.
  assert.equal(await exists(wtDegraded.worktreePath), true);
  assert.equal(await exists(wtLinux.worktreePath), true);
});

test('spawn_agent isolation="worktree" rejects non-Git and unborn directories before reserving any agent', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-wt-reject-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nonGit = join(root, 'plain-dir');
  const unborn = join(root, 'unborn-repo');
  await mkdir(nonGit, { recursive: true });
  await mkdir(unborn, { recursive: true });
  await git(unborn, ['init']);

  const toolErrors: string[] = [];
  const server = await testGateway((body, response) => {
    const results = turnToolsOf(body.messages);
    if (!results.length) {
      return void response.end(
        toolCalls(
          {
            id: 'wt_nongit',
            name: 'spawn_agent',
            arguments: {
              task_name: 'wt_nongit',
              working_dir: nonGit,
              isolation: 'worktree',
              message: 'Do work',
            },
          },
          {
            id: 'wt_unborn',
            name: 'spawn_agent',
            arguments: {
              task_name: 'wt_unborn',
              working_dir: unborn,
              isolation: 'worktree',
              message: 'Do work',
            },
          },
          {
            id: 'wt_noproj',
            name: 'spawn_agent',
            arguments: {
              task_name: 'wt_noproj',
              isolation: 'worktree',
              message: 'Do work without parent project',
            },
          },
        ),
      );
    }
    toolErrors.push(...results.map(r => textOf(r.content)));
    response.end(streamed('All invalid worktree spawns rejected.'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(context => { ctx = context; return { name: 'capture-wt-reject' }; })],
  });
  t.after(() => core.close());

  const convId = await core.root();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Try invalid worktree spawns',
    }),
  );
  await settled(core, convId);

  assert.equal(toolErrors.length, 3);
  assert.ok(toolErrors.some(e => e.includes('not inside a Git working tree')));
  assert.ok(toolErrors.some(e => e.includes('at least one commit')));
  assert.ok(toolErrors.some(e => e.includes('requires a Git project directory')));
  // Zero agents reserved, zero fallback to shared!
  assert.deepEqual(ctx.use('task').listTasks(convId), []);
});

test('parallel same-project worktree subagents isolate writes, retain dirty/committed worktrees, auto-clean clean ones, and survive restart + followup + archive', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-wt-e2e-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const repo = await initGitRepo(join(root, 'project'), {
    '.gitignore': 'node_modules/\n.build/\ntarget/\n',
    'shared.txt': 'base\n',
    'check.mjs': "import { readFileSync } from 'node:fs'; if (readFileSync('shared.txt','utf8') !== 'base\\n') process.exit(1);\n",
  });
  await mkdir(join(repo, 'node_modules', 'demo'), { recursive: true });
  await writeFile(join(repo, 'node_modules', 'demo', 'index.js'), 'export const ok = true;\n');

  const parentReports: string[] = [];
  let parentTurn = 0;

  const server = await testGateway((body, response) => {
    const messages = body.messages;
    const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n');
    const lastUser = textOf([...messages].reverse().find(m => m.role === 'user')?.content);
    const toolsCount = turnToolsOf(messages).length;

    if (system.includes('/root/worker_dirty')) {
      if (toolsCount === 0) {
        return void response.end(
          toolCalls({
            id: 'write_dirty',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.txt\n@@\n-base\n+from_worker_dirty\n*** End Patch',
            },
          }),
        );
      }
      return void response.end(streamed('DIRTY_DONE'));
    }

    if (system.includes('/root/worker_commit')) {
      if (toolsCount === 0) {
        return void response.end(
          toolCalls({
            id: 'write_commit',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.txt\n@@\n-base\n+from_worker_commit\n*** End Patch',
            },
          }),
        );
      }
      if (toolsCount === 1) {
        return void response.end(
          toolCalls({
            id: 'git_commit',
            name: 'bash',
            arguments: {
              command: 'git add shared.txt && git commit -m "worker_commit update"',
            },
          }),
        );
      }
      return void response.end(streamed('COMMIT_DONE'));
    }

    if (system.includes('/root/worker_clean')) {
      if (lastUser.includes('FOLLOWUP_WRITE')) {
        if (toolsCount === 0) {
          return void response.end(
            toolCalls({
              id: 'clean_followup_write',
              name: 'apply_patch',
              arguments: {
                patch: '*** Begin Patch\n*** Add File: followup.txt\n+recreated_ok\n*** End Patch',
              },
            }),
          );
        }
        return void response.end(streamed('CLEAN_FOLLOWUP_DONE'));
      }
      if (toolsCount === 0) {
        return void response.end(
          toolCalls({
            id: 'read_clean',
            name: 'read',
            arguments: { path: 'shared.txt' },
          }),
        );
      }
      return void response.end(streamed('CLEAN_DONE'));
    }

    // Root conversation
    const serialized = JSON.stringify(messages);
    if (serialized.includes('DIRTY_DONE') || serialized.includes('COMMIT_DONE') || serialized.includes('CLEAN_DONE') || serialized.includes('CLEAN_FOLLOWUP_DONE')) {
      parentReports.push(lastUser);
    }

    if (lastUser.includes('FOLLOWUP_CLEAN_AGENT')) {
      if (toolsCount === 0) {
        return void response.end(
          toolCalls({
            id: 'fu_clean',
            name: 'followup_task',
            arguments: { target: '/root/worker_clean', message: 'FOLLOWUP_WRITE' },
          }),
        );
      }
      return void response.end(streamed('Dispatched followup to cleaned worktree agent.'));
    }

    if (++parentTurn === 1) {
      return void response.end(
        toolCalls({
          id: 'parent_check',
          name: 'bash',
          arguments: { command: 'node check.mjs' },
        }),
      );
    }
    if (parentTurn === 2) {
      return void response.end(
        toolCalls(
          {
            id: 'sp_dirty',
            name: 'spawn_agent',
            arguments: {
              task_name: 'worker_dirty',
              isolation: 'worktree',
              fork_turns: 'none',
              message: 'Modify shared.txt without committing',
            },
          },
          {
            id: 'sp_commit',
            name: 'spawn_agent',
            arguments: {
              task_name: 'worker_commit',
              isolation: 'worktree',
              fork_turns: 'none',
              message: 'Modify shared.txt and commit it',
            },
          },
          {
            id: 'sp_clean',
            name: 'spawn_agent',
            arguments: {
              task_name: 'worker_clean',
              isolation: 'worktree',
              fork_turns: 'none',
              message: 'Read shared.txt only without modifying anything',
            },
          },
        ),
      );
    }
    return void response.end(streamed('Parent acknowledged.'));
  });
  t.after(() => server.close());

  let ctx!: ModuleContext;
  const startCore = () =>
    openCore(root, {
      env: server.env(),
      extra: [defineModule(context => { ctx = context; return { name: 'capture-wt-e2e' }; })],
    });

  let core = await startCore();
  t.after(() => core.close());

  const owner = await core.root();
  await core.conversations.update({ action: 'project', conversationId: owner, cwd: repo });
  const reqId = randomUUID();
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: owner,
      requestId: reqId,
      message: 'Verify base then run three isolated worktree workers',
    }),
  );

  const tasks = () => ctx.use('task').listTasks(owner);
  await until(
    () => tasks().filter(row => row.status === 'completed' && row.reportedAt !== null).length === 3,
    'three isolated worktree workers did not complete and report',
  );
  await settled(core, owner);

  // Parent repo remains completely untouched despite two workers writing `shared.txt` concurrently!
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'base\n');

  const dirtyRow = tasks().find(r => r.taskName === 'worker_dirty')!;
  const commitRow = tasks().find(r => r.taskName === 'worker_commit')!;
  const cleanRow = tasks().find(r => r.taskName === 'worker_clean')!;

  assert.equal(dirtyRow.isolation, 'worktree');
  assert.equal(dirtyRow.sourceRepoDir, repo);
  assert.equal(dirtyRow.worktreeStatus, 'retained');
  assert.ok(dirtyRow.worktreePath && dirtyRow.worktreePath !== repo);
  assert.equal(await readFile(join(dirtyRow.worktreePath, 'shared.txt'), 'utf8'), 'from_worker_dirty\n');

  assert.equal(commitRow.isolation, 'worktree');
  assert.equal(commitRow.sourceRepoDir, repo);
  assert.equal(commitRow.worktreeStatus, 'retained');
  assert.ok(commitRow.worktreePath && commitRow.worktreePath !== dirtyRow.worktreePath);
  assert.equal(await readFile(join(commitRow.worktreePath, 'shared.txt'), 'utf8'), 'from_worker_commit\n');
  const commitInspection = await inspectWorktree({
    worktreePath: commitRow.worktreePath,
    baseHead: commitRow.worktreeBaseHead,
    clonedDirs: commitRow.worktreeClonedDirs,
  });
  assert.equal(commitInspection.hasNewCommits, true);
  assert.equal(commitInspection.commitsAhead, 1);

  // Clean worker's worktree was automatically removed + pruned.
  assert.equal(cleanRow.isolation, 'worktree');
  assert.equal(cleanRow.sourceRepoDir, repo);
  assert.equal(cleanRow.worktreeStatus, 'cleaned');
  assert.ok(cleanRow.worktreePath);
  assert.equal(await exists(cleanRow.worktreePath), false);

  // `task.projects` exposes full isolation & worktree metadata.
  const projects = await core.task.projects({ ownerConversationId: owner });
  assert.equal(projects.length, 3);
  assert.equal(projects.find(p => p.agentId === dirtyRow.id)?.worktreeStatus, 'retained');
  assert.equal(projects.find(p => p.agentId === commitRow.id)?.worktreeStatus, 'retained');
  assert.equal(projects.find(p => p.agentId === cleanRow.id)?.worktreeStatus, 'cleaned');
  assert.equal(projects.find(p => p.agentId === dirtyRow.id)?.sourceRepoDir, repo);

  // Parent completion evidence was NOT invalidated by isolated worktree edits.
  const evidence = await ctx.use('conversations').completionEvidence(owner, reqId);
  assert.equal(evidence?.staleVerification, false);
  assert.deepEqual(evidence?.filesEdited, []);
  const subagentChanges = ctx.use('task').listSharedFileChangesByRequest(owner, reqId);
  assert.ok(subagentChanges.some(c => c.filePath === join(dirtyRow.worktreePath!, 'shared.txt')));

  // Parent reports explicitly notified about retained vs cleaned worktrees.
  const combinedReports = parentReports.join('\n');
  assert.match(combinedReports, /Worktree retained/);
  assert.match(combinedReports, /1 new commit/);
  assert.match(combinedReports, /Worktree cleaned/);

  // Plant a clean orphan + dirty orphan before restart to verify startup recovery & orphan cleanup.
  const taskModuleDir = join(root, 'data', 'modules', 'task');
  const cleanOrphan = await createIsolatedWorktree({
    moduleDirectory: taskModuleDir,
    agentId: 'crash-orphan-clean',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  const dirtyOrphan = await createIsolatedWorktree({
    moduleDirectory: taskModuleDir,
    agentId: 'crash-orphan-dirty',
    targetDir: repo,
    options: { platform: 'linux' },
  });
  await writeFile(join(dirtyOrphan.worktreePath, 'unsaved.txt'), 'do not lose\n');

  await core.close();
  core = await startCore();
  await ctx.use('conversations').recovered();

  // Startup orphan cleanup removed clean orphan and preserved dirty orphan + retained worktrees.
  await until(async () => !(await exists(cleanOrphan.worktreePath)), 'clean orphan was not swept on startup');
  assert.equal(await exists(dirtyOrphan.worktreePath), true);
  assert.equal(await exists(dirtyRow.worktreePath), true);
  assert.equal(await exists(commitRow.worktreePath), true);
  assert.equal(
    (await core.task.projects({ ownerConversationId: owner })).find(p => p.agentId === dirtyRow.id)
      ?.worktreeStatus,
    'retained',
  );

  // Follow-up on previously cleaned `worker_clean` recreates its worktree, writes a file, and retains it!
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: owner,
      requestId: randomUUID(),
      message: 'FOLLOWUP_CLEAN_AGENT',
    }),
  );
  await until(
    () => tasks().find(r => r.taskName === 'worker_clean')?.turnCount === 2 &&
      tasks().find(r => r.taskName === 'worker_clean')?.status === 'completed',
    'worker_clean followup did not complete',
  );
  await settled(core, owner);

  const recreatedClean = tasks().find(r => r.taskName === 'worker_clean')!;
  assert.equal(recreatedClean.worktreeStatus, 'retained');
  assert.equal(
    await readFile(join(recreatedClean.worktreePath!, 'followup.txt'), 'utf8'),
    'recreated_ok\n',
  );

  // Archiving the owner conversation preserves dirty/committed worktrees (never silently drops code).
  await core.conversations.update({ action: 'archive', conversationId: owner, archived: true });
  assert.equal(await exists(dirtyRow.worktreePath), true);
  assert.equal(await exists(commitRow.worktreePath), true);
  assert.equal(await exists(recreatedClean.worktreePath!), true);
  assert.equal(
    worktreePathForAgent(taskModuleDir, dirtyRow.id).endsWith(dirtyRow.id),
    true,
  );
});

test('interrupt_agent and promoted conversation archive auto-clean clean worktrees while retaining dirty ones', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wivyn-wt-archive-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = await initGitRepo(join(root, 'repo'), { 'shared.txt': 'base\n' });

  let releaseHanging!: () => void;
  const hangingStarted = new Promise<void>(resolve => {
    releaseHanging = resolve;
  });
  let hangGateResolve!: () => void;
  const hangGate = new Promise<void>(resolve => {
    hangGateResolve = resolve;
  });

  const server = await testGateway(async (body, response) => {
    const messages = body.messages;
    const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n');
    const lastUser = textOf([...messages].reverse().find(m => m.role === 'user')?.content);
    const toolsCount = turnToolsOf(messages).length;

    if (system.includes('/root/clean_promoted')) {
      return void response.end(streamed('PROMOTED_CLEAN_READY'));
    }
    if (system.includes('/root/hang_dirty')) {
      if (toolsCount === 0) {
        return void response.end(
          toolCalls({
            id: 'hd_write',
            name: 'apply_patch',
            arguments: {
              patch: '*** Begin Patch\n*** Update File: shared.txt\n@@\n-base\n+in_flight_edit\n*** End Patch',
            },
          }),
        );
      }
      releaseHanging();
      await hangGate;
      return void response.end(streamed('NEVER_REACHED'));
    }

    if (lastUser.includes('SPAWN_PROMOTE_AND_HANG') && toolsCount === 0) {
      return void response.end(
        toolCalls(
          {
            id: 'sp_prom',
            name: 'spawn_agent',
            arguments: {
              task_name: 'clean_promoted',
              isolation: 'worktree',
              fork_turns: 'none',
              message: 'Prepare clean worktree',
            },
          },
          {
            id: 'sp_hang',
            name: 'spawn_agent',
            arguments: {
              task_name: 'hang_dirty',
              isolation: 'worktree',
              fork_turns: 'none',
              message: 'Write then wait',
            },
          },
        ),
      );
    }
    if (lastUser.includes('INTERRUPT_HANG') && toolsCount === 0) {
      return void response.end(
        toolCalls({
          id: 'int_hang',
          name: 'interrupt_agent',
          arguments: { target: '/root/hang_dirty' },
        }),
      );
    }
    return void response.end(streamed('OK'));
  });
  t.after(() => {
    hangGateResolve();
    return server.close();
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: server.env(),
    extra: [defineModule(context => { ctx = context; return { name: 'capture-wt-archive' }; })],
  });
  t.after(() => core.close());

  const owner = await core.root();
  await core.conversations.update({ action: 'project', conversationId: owner, cwd: repo });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: owner,
      requestId: randomUUID(),
      message: 'SPAWN_PROMOTE_AND_HANG',
    }),
  );
  await hangingStarted;
  await settled(core, owner);

  const tasks = () => ctx.use('task').listTasks(owner);
  await until(
    () => tasks().find(r => r.taskName === 'clean_promoted')?.status === 'completed',
    'clean_promoted did not complete',
  );

  // Interrupt `hang_dirty` while it has an uncommitted write -> must retain its worktree!
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: owner,
      requestId: randomUUID(),
      message: 'INTERRUPT_HANG',
    }),
  );
  await settled(core, owner);
  hangGateResolve();

  const hangRow = tasks().find(r => r.taskName === 'hang_dirty')!;
  assert.equal(hangRow.status, 'interrupted');
  assert.equal(hangRow.worktreeStatus, 'retained');
  assert.equal(await readFile(join(hangRow.worktreePath!, 'shared.txt'), 'utf8'), 'in_flight_edit\n');

  // Promote `clean_promoted`, run a follow-up that recreates its clean worktree, then archive the
  // promoted conversation -> clean worktree must be removed and pruned!
  const promRow = tasks().find(r => r.taskName === 'clean_promoted')!;
  assert.equal(promRow.worktreeStatus, 'cleaned');
  await core.task.promote({ conversationId: promRow.childConversationId! });
  await core.conversations.submit(
    SubmissionSchema.parse({
      schemaVersion: 1,
      conversationId: promRow.childConversationId!,
      requestId: randomUUID(),
      message: 'Inspect again without edits',
    }),
  );
  await until(
    () => tasks().find(r => r.taskName === 'clean_promoted')?.turnCount === 2 &&
      tasks().find(r => r.taskName === 'clean_promoted')?.status === 'completed',
    'promoted clean turn 2 did not finish',
  );
  const promActive = tasks().find(r => r.taskName === 'clean_promoted')!;
  assert.equal(promActive.worktreeStatus, 'active');
  assert.equal(await exists(promActive.worktreePath!), true);

  await core.conversations.update({
    action: 'archive',
    conversationId: promActive.childConversationId!,
    archived: true,
  });
  const promArchived = tasks().find(r => r.taskName === 'clean_promoted')!;
  assert.equal(promArchived.worktreeStatus, 'cleaned');
  assert.equal(await exists(promArchived.worktreePath!), false);
});
