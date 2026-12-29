import { randomUUID } from 'node:crypto';
import { applyProjectEdit } from '../../runtime/file-observe.js';
import assert from 'node:assert/strict';
import { chmod, symlink, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { WaitAgentDetailsSchema, WaitAgentResultSchema, parseWaitAgentResult } from '@wivyn/protocol';
import type { EntryClassification } from '../conversations/registry.js';
import { renderWorkingStateReminder } from '../context/working-state.js';
import { sanitizeEntriesForForkContext } from './fork-context.js';
import { renderSubagentReportMessage } from './helpers.js';
import { LayerFSClient } from './layerfs.js';
import { collectFinalStatuses, normalizeWaitTimeoutMs } from './wait.js';
import {
  type BaselineSnapshot,
  reconcileEditsAgainstHost,
  snapshotFromBuffer,
  TurnWorkspaceManager,
  type WorkspaceFileEdit,
} from './workspace.js';

test('H6: reconcileEditsAgainstHost compares actual fork baseline against fresh host content', async t => {
  const project = await mkdtemp(join(tmpdir(), 'wivyn-h6-reconcile-'));
  t.after(() => rm(project, { recursive: true, force: true }));

  const baseText = 'line1\nline2\nline3\nline4\nline5\n';
  const hostDisjointText = 'HOST_TOP\nline2\nline3\nline4\nline5\n';
  const workerDisjointText = 'line1\nline2\nline3\nline4\nWORKER_BOTTOM\n';
  const workerOverlappingText = 'WORKER_TOP\nline2\nline3\nline4\nline5\n';

  // 1. Disjoint external host edit after fork -> clean 3-way auto-merge (NOT silent overwrite!)
  await writeFile(join(project, 'disjoint.txt'), hostDisjointText);
  const baseMap = new Map<string, BaselineSnapshot>([
    ['disjoint.txt', snapshotFromBuffer(Buffer.from(baseText))],
  ]);
  const resDisjoint = await reconcileEditsAgainstHost(
    [{ relPath: 'disjoint.txt', action: 'write', content: Buffer.from(workerDisjointText), mode: 0o644 }],
    baseMap,
    project,
    'worker-1',
  );
  assert.deepEqual(resDisjoint.conflictFiles, []);
  assert.deepEqual(resDisjoint.mergedFiles, ['disjoint.txt']);
  assert.equal(resDisjoint.cleanEdits.length, 1);
  assert.equal(
    (resDisjoint.cleanEdits[0] as Extract<WorkspaceFileEdit, { action: 'write' }>).content.toString('utf8'),
    'HOST_TOP\nline2\nline3\nline4\nWORKER_BOTTOM\n',
  );

  // 2. Overlapping external host edit after fork -> conflict reported, host NOT overwritten!
  await writeFile(join(project, 'overlap.txt'), hostDisjointText);
  const overlapBase = new Map<string, BaselineSnapshot>([
    ['overlap.txt', snapshotFromBuffer(Buffer.from(baseText))],
  ]);
  const resOverlap = await reconcileEditsAgainstHost(
    [{ relPath: 'overlap.txt', action: 'write', content: Buffer.from(workerOverlappingText), mode: 0o644 }],
    overlapBase,
    project,
    'worker-1',
  );
  assert.deepEqual(resOverlap.cleanEdits, []);
  assert.deepEqual(resOverlap.conflictFiles, ['overlap.txt']);
  assert.match(resOverlap.conflictDetails[0] ?? '', /3-way conflict/);

  // 3. Repeated same-worker turn: after refreshing baseline, an external host edit before turn 2 is caught!
  const turn2Base = new Map<string, BaselineSnapshot>(resDisjoint.nextBaselines);
  await writeFile(join(project, 'disjoint.txt'), 'HOST_TOP\nline2\nline3\nline4\nHOST_CHANGED_BOTTOM\n');
  const resTurn2 = await reconcileEditsAgainstHost(
    [
      {
        relPath: 'disjoint.txt',
        action: 'write',
        content: Buffer.from('HOST_TOP\nline2\nline3\nline4\nWORKER_SECOND_BOTTOM\n'),
        mode: 0o644,
      },
    ],
    turn2Base,
    project,
    'worker-1',
  );
  assert.deepEqual(resTurn2.cleanEdits, []);
  assert.deepEqual(resTurn2.conflictFiles, ['disjoint.txt']);

  // 4. Delete vs host modify conflict & both-created-differently conflict
  await writeFile(join(project, 'del.txt'), 'host-modified\n');
  await writeFile(join(project, 'both.txt'), 'host-created\n');
  const miscBase = new Map<string, BaselineSnapshot>([
    ['del.txt', snapshotFromBuffer(Buffer.from('original\n'))],
    ['both.txt', { kind: 'absent' }],
  ]);
  const resMisc = await reconcileEditsAgainstHost(
    [
      { relPath: 'del.txt', action: 'delete' },
      { relPath: 'both.txt', action: 'write', content: Buffer.from('worker-created\n'), mode: 0o644 },
    ],
    miscBase,
    project,
    'worker-1',
  );
  assert.deepEqual(resMisc.cleanEdits, []);
  assert.deepEqual(resMisc.conflictFiles.sort(), ['both.txt', 'del.txt']);
});

test('H7: cold rebuild retires busy store generation instead of destroying a live worker store', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-h7-store-gen-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const dataDir = join(root, 'data');
  await mkdir(project, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(project, 'a.txt'), 'v1\n');

  const mountedDirs = new Map<string, string>();
  const removedSandboxes: string[] = [];
  let forkCount = 0;

  // Mock LayerFS binaries + client operations so this test runs deterministically everywhere (including Linux without binaries).
  t.mock.method(TurnWorkspaceManager.prototype as unknown as { getBinaries: () => Promise<unknown> }, 'getBinaries', async () => ({
    layerfs: '/mock/layerfs',
    layerfsd: '/mock/layerfsd',
  }));
  t.mock.method(LayerFSClient.prototype, 'getProject', async () => null);
  t.mock.method(LayerFSClient.prototype, 'initHome', async () => {});
  t.mock.method(LayerFSClient.prototype, 'createStore', async () => {});
  t.mock.method(LayerFSClient.prototype, 'initProject', async () => {});
  t.mock.method(LayerFSClient.prototype, 'createSandbox', async () => {});
  t.mock.method(LayerFSClient.prototype, 'forkBranch', async () => {
    forkCount++;
  });
  t.mock.method(LayerFSClient.prototype, 'mountWorkspace', async function (this: LayerFSClient, _sandbox: string, branch: string) {
    const dir = join(root, `mnt-${branch}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'a.txt'), 'v1\n');
    mountedDirs.set(branch, dir);
    return { workspace: `ws-${branch}`, path: dir };
  });
  t.mock.method(LayerFSClient.prototype, 'unmountWorkspace', async () => {});
  t.mock.method(LayerFSClient.prototype, 'removeBranch', async () => {});
  t.mock.method(LayerFSClient.prototype, 'removeSandbox', async function (this: LayerFSClient) {
    removedSandboxes.push(String((this as unknown as { homeDir: string }).homeDir));
  });

  const mgr = new TurnWorkspaceManager(() => dataDir);
  t.after(() => mgr.cleanupAll({ removePersistentStores: true }));

  // Turn 1 acquires a live lease on generation 0.
  const lease1 = await mgr.acquire({ turnKey: 'conv:req-1', projectCwd: project, branch: 'b1' });
  const home1 = lease1.homeDir!;
  assert.ok(home1);
  // Ignore any pre-init cleanup before lease1 existed; assert lease2's cold rebuild never destroys home1!
  removedSandboxes.length = 0;

  // Turn 2 triggers a cold rebuild (getProject returns null) WHILE lease1 is still live!
  const lease2 = await mgr.acquire({ turnKey: 'conv:req-2', projectCwd: project, branch: 'b2' });
  const home2 = lease2.homeDir!;
  assert.notEqual(home2, home1, 'cold rebuild while busy must allocate a new store generation');
  assert.equal(
    removedSandboxes.includes(home1),
    false,
    'live worker store generation MUST NOT be destroyed while lease1 is active',
  );
  assert.equal(forkCount, 2);

  t.mock.method(LayerFSClient.prototype, 'workspaceStatus', async () => ({ changes: [{ path: 'a.txt', change: 'modified' }] }));
  t.mock.method(LayerFSClient.prototype, 'commitWorkspace', async () => { throw new Error('checkpoint failed'); });
  for (const dryRun of [true, false]) {
    let published = false;
    await assert.rejects(lease1.finalize(async () => { published = true; },
      { dryRun, onStage: () => { published = true; } }), /checkpoint failed/);
    assert.equal(published, false);
  }

  // Releasing lease1 finally retires and destroys generation 0 cleanly without affecting generation 1.
  await lease1.release();
  assert.equal(removedSandboxes.includes(home1), true, 'retired generation destroyed once last lease releases');
  assert.equal(removedSandboxes.includes(home2), false, 'current generation remains intact for lease2');
  await lease2.release();
});

test('H14: fork_context honors effective contributions, strips internal inputs/aborted partials/compaction file-ops/split reminders', () => {
  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'ORIGINAL_OMITTED_SECRET', timestamp: 1 }],
    },
    {
      id: 2 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'ORIGINAL_BEFORE_REPLACE', timestamp: 2 }],
    },
    {
      id: 3 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'ABORTED_PARTIAL_SHOULD_NOT_LEAK' }],
          stopReason: 'aborted',
          timestamp: 3,
        } as never,
      ],
    },
    {
      id: 4 as EntryId,
      conversationId: 1 as never,
      kind: 'wivyn.task-report',
      model: [{ role: 'user', content: '[Subagent finished] INTERNAL_REPORT_SECRET', timestamp: 4 }],
    },
    {
      id: 5 as EntryId,
      conversationId: 1 as never,
      kind: 'wivyn.routine-trigger',
      model: [{ role: 'user', content: 'ROUTINE_TRIGGER_SECRET', timestamp: 5 }],
    },
    {
      id: 6 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.compaction',
      model: [
        {
          role: 'user',
          content:
            'Compacted summary.\n\n<wivyn-file-ops>\nread: secret.env\n</wivyn-file-ops>\n<wivyn-internal>DROP_ME</wivyn-internal>',
          timestamp: 6,
        },
      ],
    },
    {
      id: 7 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Owner question <wivyn-working-state>\nsplit start' },
            { type: 'text', text: 'split end</wivyn-working-state> visible tail' },
          ],
          timestamp: 7,
        },
      ],
    },
  ];

  // Effective contributions: entry 1 omitted ([]), entry 2 replaced!
  const contributions = [
    [],
    [{ role: 'user' as const, content: 'REPLACED_SAFE_TEXT', timestamp: 2 }],
    entries[2]!.model!,
    entries[3]!.model!,
    entries[4]!.model!,
    entries[5]!.model!,
    entries[6]!.model!,
  ];

  const classification: EntryClassification = {
    inputKindByEntry: new Map([
      [2 as EntryId, 'owner'],
      [4 as EntryId, 'backgroundTask'],
      [5 as EntryId, 'routine'],
      [7 as EntryId, 'owner'],
    ]),
    wireProvenanceByEntry: new Map(),
    internalFeedbackEntryIds: new Set(),
    candidateAnswerEntryIds: new Set(),
    supersededAnswerEntryIds: new Set(),
    finalAnswerEntryIds: new Set(),
    feedbackRecords: [],
    abortedReviewAnswerEntryIds: new Set(),
    failedReviewAnswerEntryIds: new Set(),
  };

  const tagged = 'left<wivyn-internal>hidden</wivyn-internal>right';
  for (let i = 1; i < tagged.length; i++) {
    const split = [tagged.slice(0, i), tagged.slice(i)].map(text => ({ type: 'text' as const, text }));
    const safe = sanitizeEntriesForForkContext([entries[6]!], { classification,
      contributions: [[{ role: 'user', content: split, timestamp: 7 }]],
    });
    assert.match(JSON.stringify(safe), /leftright/);
  }
  const forked = sanitizeEntriesForForkContext(entries, { classification, contributions });
  const serialized = JSON.stringify(forked);
  assert.doesNotMatch(serialized, /ORIGINAL_OMITTED_SECRET/);
  assert.doesNotMatch(serialized, /ORIGINAL_BEFORE_REPLACE/);
  assert.doesNotMatch(serialized, /ABORTED_PARTIAL_SHOULD_NOT_LEAK/);
  assert.doesNotMatch(serialized, /INTERNAL_REPORT_SECRET/);
  assert.doesNotMatch(serialized, /ROUTINE_TRIGGER_SECRET/);
  assert.doesNotMatch(serialized, /wivyn-file-ops|secret\.env|DROP_ME/);
  assert.doesNotMatch(serialized, /wivyn-working-state|split start|split end/);
  assert.match(serialized, /REPLACED_SAFE_TEXT/);
  assert.match(serialized, /Compacted summary/);
  assert.match(serialized, /Owner question/);
  assert.match(serialized, /visible tail/);
});

test('H16 + M1 + M2 + M3: working-state preserves all 6 open agent IDs, timeout normalization, __proto__ Zod safety, and workspace-preserving reports', () => {
  // H16: 6 open completed agents with long descriptions must ALL keep their IDs in restored working state!
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    id: `agent-open-000${i + 1}`,
    status: 'completed',
    kind: 'explorer',
    description: `Very long description ${i + 1} `.repeat(10),
  }));
  const reminder = renderWorkingStateReminder({
    compactionEntryId: 10,
    todos: [],
    activePlan: null,
    tasks,
    totalTaskCount: 6,
    processes: [],
    recentFiles: [],
    originalDelegation: null,
    maxTokens: 160,
  });
  assert.ok(reminder);
  for (let i = 1; i <= 6; i++) {
    assert.match(reminder, new RegExp(`agent-open-000${i}`), `must keep open agent ${i} ID discoverable`);
  }

  // M1: Timeout normalization clamps values below min and above max.
  assert.equal(normalizeWaitTimeoutMs(undefined), 30_000);
  assert.equal(normalizeWaitTimeoutMs(500), 10_000);
  assert.equal(normalizeWaitTimeoutMs(9_999_999), 3_600_000);

  // M2: `__proto__` returns `not_found` and survives Zod `WaitAgentResultSchema.parse` & JSON serialization!
  const collected = collectFinalStatuses(undefined, 'owner-1', ['__proto__', 'missing-1']);
  assert.equal(collected.count, 2);
  assert.equal(Object.hasOwn(collected.status, '__proto__'), true);
  assert.deepEqual(collected.status['__proto__'], { status: 'not_found' });
  const parsed = parseWaitAgentResult({ status: collected.status, timed_out: false });
  for (const schema of [WaitAgentDetailsSchema, WaitAgentResultSchema]) {
    const result = JSON.parse(JSON.stringify(schema.parse(parsed)));
    assert.equal(Object.hasOwn(result.status, '__proto__'), true);
    assert.deepEqual(result.status.__proto__, { status: 'not_found' });
    assert.equal(schema.safeParse({ status: { ['__proto__']: null }, timed_out: false }).success, false);
  }
  assert.deepEqual(parsed.status['__proto__'], { status: 'not_found' });
  assert.equal(
    JSON.stringify(parsed),
    '{"status":{"__proto__":{"status":"not_found"},"missing-1":{"status":"not_found"}},"timed_out":false}',
  );

  // M3: Bounded notification keeps workspace notes (conflicts & staged branch ID) intact even with long prose.
  const longProse = 'Detailed finding sentence. '.repeat(250);
  const reportText = renderSubagentReportMessage({
    id: 'agent-m3',
    status: 'completed',
    role: 'worker',
    nickname: 'Atlas',
    description: 'Big audit',
    answer: longProse,
    workspaceReport: {
      stagedBranch: 't-abc123-t1-99aa',
      conflictFiles: ['src/critical.ts'],
      conflictDetails: ['- src/critical.ts (3-way conflict)'.repeat(300)],
      stagedPreview: 'x'.repeat(8000),
    },
  });
  assert.ok(reportText.length <= 4_000);
  assert.match(reportText, /t-abc123-t1-99aa/, 'staged branch ID must not be truncated away');
  assert.match(reportText, /src\/critical\.ts/, 'conflict note must not be truncated away');
});

test('long plan keeps all six UUIDs and never exposes budget language', () => {
  const tasks = Array.from({length: 6}, () => ({id: randomUUID(), status: 'completed', kind: 'worker', description: 'x'.repeat(200)}));
  const text = renderWorkingStateReminder({ compactionEntryId: 1, tasks, activePlan: 'long plan '.repeat(2000),
    todos: [], processes: [], recentFiles: [], originalDelegation: null })!;
  for (const task of tasks) assert.ok(text.includes(task.id));
  assert.doesNotMatch(text, /budget|token limit/i);
});

test('host reconciliation preserves chmod, detects divergence and rejects unsafe paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-safe-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const edit = { relPath: 'script', action: 'write' as const, content: Buffer.from('new'), mode: 0o644 };
  const baseline = new Map([['script', snapshotFromBuffer(Buffer.from('old'), 0o644)]]);
  await writeFile(join(root, 'script'), 'old');
  await chmod(join(root, 'script'), 0o755);
  const result = await reconcileEditsAgainstHost([edit], baseline, root, 'worker');
  assert.deepEqual(result.cleanEdits, [{ ...edit, mode: 0o755 }]);
  const clash = await reconcileEditsAgainstHost([{ ...edit, mode: 0o600 }], baseline, root, 'worker');
  assert.deepEqual(clash.conflictFiles, ['script']);
  await symlink(join(root, 'missing'), join(root, 'link'));
  await symlink(root, join(root, 'ancestor'));
  for (const relPath of ['link', 'ancestor/missing', 'script/unsafe', '../escape']) {
    await assert.rejects(reconcileEditsAgainstHost([{ ...edit, relPath }], baseline, root, 'worker'));
    await assert.rejects(applyProjectEdit(root, { ...edit, relPath }));
  }
  await assert.rejects(lstat(join(root, 'missing')), {code: 'ENOENT'});
});

test('cleanup propagates non-absence and unrelated LayerFS errors', async t => {
  const homeDir = await mkdtemp(join(tmpdir(), 'lease-cleanup-'));
  t.after(() => rm(homeDir, {recursive: true, force: true}));
  const mgr = new TurnWorkspaceManager(() => homeDir);
  const info = {homeDir, workspaceHandle: 'handle', branch: 'branch'};
  await writeFile(join(homeDir, 'file'),'file');
  await assert.rejects(mgr.cleanupPersistedLease({...info,homeDir:join(homeDir,'file','bad')}),{code:'ENOTDIR'});
  t.mock.method(mgr as unknown as {getBinaries: () => Promise<unknown>},'getBinaries',async()=>({}));
  const unmount = t.mock.method(LayerFSClient.prototype,'unmountWorkspace',async()=>{throw new Error('ENOENT executable not found');});
  await assert.rejects(mgr.cleanupPersistedLease(info), /executable/);
  unmount.mock.mockImplementation(async()=>{throw Object.assign(new Error('missing'),{code:'WorkspaceNotFound'});});
  t.mock.method(LayerFSClient.prototype,'removeBranch',async()=>{throw Object.assign(new Error('missing'),{code:'BranchNotFound'});});
  await mgr.cleanupPersistedLease(info);
});
