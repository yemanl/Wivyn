import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { spawn } from 'node:child_process';
import { BACKGROUND_CONTEXT, defineModule, type ModuleTool } from '../../runtime/module.js';
import { settled, until } from '../../testing/core.js';
import { createContextCapture, createReviewGate } from '../../testing/harness/controls.js';
import {
  allItems,
  beginScenarioScope,
  disposeScenarioScope,
  lastUserText,
  respondText,
  respondTools,
  runInScenarioScope,
  scenarioCore,
  scenarioRoot,
  submission,
  toolTextsAfterLastUser,
  trackChildProcess,
  trackedGateway,
} from '../../testing/harness/support.js';
import { FeedbackEntry } from './registry.js';
import { outcomes } from '../../testing/outcomes.js';
import { extractTurnCompletionEvidence, MAX_COMPLETION_CONTINUATIONS, TurnEvidenceDoc } from './evidence.js';

async function withScope<T>(fn: () => Promise<T>): Promise<T> {
  const scope = beginScenarioScope();
  try {
    return await runInScenarioScope(scope, fn);
  } finally {
    await disposeScenarioScope(scope);
  }
}

function addFilePatch(path: string, content: string): string {
  const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
  return ['*** Begin Patch', `*** Add File: ${path}`, ...lines.map(line => `+${line}`), '*** End Patch'].join('\n');
}

async function createCacheProject(root: string): Promise<string> {
  const project = join(root, 'project');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'cache.mjs'), "export const result = 'stale';\n");
  await writeFile(
    join(project, 'check.mjs'),
    [
      "import { result } from './cache.mjs';",
      "if (result !== 'recovered') { console.error('FAIL:', result); process.exit(1); }",
      "console.log('VERIFIED');",
      '',
    ].join('\n'),
  );
  return project;
}

test('evidence: verified edit settles answered on first pass with zero extra requests', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-verified-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';\n") },
        });
        return;
      }
      if (index === 1) {
        respondTools(response, {
          id: 'c1',
          name: 'bash',
          arguments: { command: 'node check.mjs' },
        });
        return;
      }
      respondText(response, 'Fixed cache.mjs and verified with node check.mjs.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    const req = submission(convId, 'Fix cache.mjs so node check.mjs passes, then verify it.');
    await core.conversations.submit(req);
    const snap = await settled(core, convId);
    assert.equal(outcomes(snap)[0]?.outcome.status, 'answered');
    assert.equal(server.requests.length, 3);

    const evidence = await cap.context.use('conversations').completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.filesEdited.length, 1);
    assert.equal(evidence.verifications.length, 1);
    assert.equal(evidence.verifications[0]!.exitStatus, 'passed');
    assert.equal(evidence.staleVerification, false);
    assert.deepEqual(evidence.gaps, []);
    assert.equal(evidence.continuationCount, 0);
  });
});

test('evidence: compound shell verification keeps its command, exit code and final answer across reopen', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-compound-');
    const project = await createCacheProject(root);
    const command = 'cd "$PWD" && node check.mjs';
    const answer = 'Fixed cache.mjs and verified it with node check.mjs.';
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'edit', name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';\n") },
        });
      } else if (index === 1) {
        respondTools(response, { id: 'compound', name: 'bash', arguments: { command } });
      } else respondText(response, answer);
    });
    const cap = createContextCapture();
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    await core.conversations.update({ action: 'project', conversationId: id, cwd: project });
    const req = submission(id, 'Fix cache.mjs and verify with `node check.mjs`.');
    await core.conversations.submit(req);
    assert.equal((await settled(core, id)).turns[0]?.status, 'answered');
    assert.equal(server.requests.length, 3);
    const native = await cap.context.use('conversations').resolve(id);
    await until(async () => Boolean((await cap.context.harness().snapshot(
      TurnEvidenceDoc, native.id, BACKGROUND_CONTEXT,
    ))?.turns.length));
    await core.close();

    const reopened = createContextCapture();
    const next = await scenarioCore(root, { env: server.env(), extra: [reopened.module] });
    assert.equal((await settled(next, id)).turns[0]?.status, 'answered');
    const conversations = reopened.context.use('conversations');
    const classified = await conversations.classifyNativeConversation(native.id);
    assert.deepEqual(classified?.classification.feedbackRecords, []);
    assert.equal((await conversations.requestResult(id, req.requestId)).finalAnswer, answer);
    const doc = await reopened.context.harness().snapshot(TurnEvidenceDoc, native.id, BACKGROUND_CONTEXT);
    assert.deepEqual(doc?.settlements, []);
    const evidence = doc?.turns.find(row => row.requestId === req.requestId);
    assert.ok(evidence);
    assert.deepEqual(evidence.gaps, ['unverified_changes']);
    assert.equal(evidence.continuationCount, 0);
    assert.equal(evidence.verifications.length, 1);
    const run = evidence.verifications[0]!;
    assert.equal(run.command, command);
    assert.equal(run.exitCode, 0);
    assert.equal(run.exitStatus, 'passed');
    assert.ok(run.startEntryId !== null && evidence.lastEditEntryId !== null);
    assert.ok(run.startEntryId > evidence.lastEditEntryId);
    assert.equal(server.requests.length, 3);
  });
});

test('evidence: only the unanswered question blocks a turn with an unverified edit', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-mixed-');
    const cap = createContextCapture();
    const failedAsk = defineModule(() => ({
      name: 'failed-ask',
      wraps: [{ all: true, wrap(tool: ModuleTool): ModuleTool {
        if (tool.name !== 'ask_owner') return tool;
        return { ...tool, async execute() { return { output: [], isError: true }; } };
      } }],
    }));
    const server = await trackedGateway((_body, response, index) => {
      if (!index) respondTools(response,
        { id: 'edit', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', 'updated') } },
        { id: 'ask', name: 'ask_owner', arguments: { question: 'Which branch?' } });
      else respondText(response, 'Updated cache.mjs.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module, failedAsk] });
    const id = await core.root();
    await core.conversations.update({ action: 'project', conversationId: id, cwd: await createCacheProject(root) });
    const req = submission(id, 'Fix cache.mjs and verify it.');
    await core.conversations.submit(req);
    assert.equal((await settled(core, id)).turns[0]?.status, 'failed');
    const conversations = cap.context.use('conversations');
    const evidence = await conversations.completionEvidence(id, req.requestId);
    assert.deepEqual(evidence?.gaps, ['unverified_changes', 'unresolved_ask']);
    assert.equal(evidence.continuationCount, MAX_COMPLETION_CONTINUATIONS);
    const native = await conversations.resolve(id);
    const classified = await conversations.classifyNativeConversation(native.id);
    const feedback = classified!.classification.feedbackRecords.map(record => record.data);
    assert.deepEqual(feedback.map(f => [f.decision, f.reason]), [
      ['continue', 'unresolved_ask'], ['failed', 'unresolved_ask'],
    ]);
    assert.doesNotMatch(feedback[0]!.summary ?? '', /unverified changes/i);
    const doc = await cap.context.harness().snapshot(TurnEvidenceDoc, native.id, BACKGROUND_CONTEXT);
    assert.deepEqual(doc?.settlements.map(item => item.reason), ['unresolved_ask']);
  });
});

test('evidence: a revert leaves stale verification visible without rejecting the final answer', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-stale-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';\n") },
        });
        return;
      }
      if (index === 1) {
        respondTools(response, {
          id: 'c1',
          name: 'bash',
          arguments: { command: 'node check.mjs' },
        });
        return;
      }
      if (index === 2) {
        // Revert back to original baseline content so TurnChangesDoc diff alone would look empty!
        respondTools(response, {
          id: 'w2-revert',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'stale';\n") },
        });
        return;
      }
      respondText(response, 'Fixed cache.mjs and verified it with node check.mjs.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    const req = submission(convId, 'Fix cache.mjs so node check.mjs passes, then verify it.');
    await core.conversations.submit(req);
    const snap = await settled(core, convId);
    assert.equal(outcomes(snap)[0]?.outcome.status, 'answered');
    assert.equal(server.requests.length, 4);

    const conversations = cap.context.use('conversations');
    const evidence = await conversations.completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.staleVerification, true);
    assert.equal(evidence.continuationCount, 0);
    assert.deepEqual(evidence.gaps, ['stale_verification']);

    const items = await allItems(core, convId);
    assert.equal(items.filter(item => item.type === 'message' && item.answer === 'final').length, 1);
    const reqResult = await conversations.requestResult(convId, req.requestId);
    assert.equal(reqResult.status, 'answered');
    assert.equal(reqResult.finalAnswer, 'Fixed cache.mjs and verified it with node check.mjs.');
    assert.equal(reqResult.reply, reqResult.finalAnswer);
  });
});

test('evidence: a voluntary check after the last edit clears stale verification', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-stale-recover-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';\n") },
        });
        return;
      }
      if (index === 1) {
        respondTools(response, { id: 'c1', name: 'bash', arguments: { command: 'node check.mjs' } });
        return;
      }
      if (index === 2) {
        respondTools(response, {
          id: 'w2',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered'; // comment\n") },
        });
        return;
      }
      if (index === 3) {
        respondTools(response, { id: 'c2', name: 'bash', arguments: { command: 'node check.mjs' } });
        return;
      }
      respondText(response, 'Re-verified cache.mjs with node check.mjs; VERIFIED.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    const req = submission(convId, 'Fix cache.mjs so node check.mjs passes, then verify it.');
    await core.conversations.submit(req);
    const snap = await settled(core, convId);
    assert.equal(outcomes(snap)[0]?.outcome.status, 'answered');

    const evidence = await cap.context.use('conversations').completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.staleVerification, false);
    assert.deepEqual(evidence.gaps, []);
    assert.equal(evidence.continuationCount, 0);
    assert.equal(evidence.verifications.length, 2);

    const reqResult = await cap.context.use('conversations').requestResult(convId, req.requestId);
    assert.equal(reqResult.status, 'answered');
    assert.match(reqResult.finalAnswer ?? '', /Re-verified cache\.mjs/);
  });
});

test('evidence: positive/negative boundaries never trigger extra requests on chat, probes, read-only audits, or unverified writes', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-boundaries-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (prompt.includes('Translate')) {
        respondText(response, '早上好');
        return;
      }
      if (prompt.includes('Do not modify files')) {
        if (tools.length === 0) {
          respondTools(response, { id: 'probe-check', name: 'bash', arguments: { command: 'node check.mjs' } });
          return;
        }
        respondText(response, 'cache.mjs exports stale instead of recovered.');
        return;
      }
      if (prompt.includes('Search for MISSING')) {
        if (tools.length === 0) {
          respondTools(response, {
            id: 'probe-grep',
            name: 'bash',
            arguments: { command: 'grep -R -n -- MISSING_TOKEN .' },
          });
          return;
        }
        respondText(response, 'No match found.');
        return;
      }
      if (prompt.includes('Write note.txt')) {
        if (tools.length === 0) {
          respondTools(response, {
            id: 'write-note',
            name: 'apply_patch',
            arguments: { patch: addFilePatch('note.txt', 'hello\n') },
          });
          return;
        }
        respondText(response, 'Wrote note.txt.');
        return;
      }
      respondText(response, 'ok');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });

    // 1. Ordinary chat -> exactly 1 request
    const rChat = submission(convId, 'Translate "Good morning" into Chinese.');
    await core.conversations.submit(rChat);
    await settled(core, convId);
    assert.equal(server.requests.length, 1);

    // 2. Expected failing probe -> exactly 2 requests (1 tool + 1 answer)
    const beforeProbe = server.requests.length;
    const rProbe = submission(convId, 'Run node check.mjs; Do not modify files, explain it.');
    await core.conversations.submit(rProbe);
    await settled(core, convId);
    assert.equal(server.requests.length - beforeProbe, 2);

    // 3. Expected grep exit 1 -> exactly 2 requests
    const beforeGrep = server.requests.length;
    const rGrep = submission(convId, 'Search for MISSING_TOKEN in the repo.');
    await core.conversations.submit(rGrep);
    await settled(core, convId);
    assert.equal(server.requests.length - beforeGrep, 2);

    // 4. Write without verification request -> exactly 2 requests, immediate answered
    const beforeWrite = server.requests.length;
    const rWrite = submission(convId, 'Write note.txt and answer.');
    await core.conversations.submit(rWrite);
    const snap = await settled(core, convId);
    assert.equal(server.requests.length - beforeWrite, 2);
    assert.ok(outcomes(snap).every(o => o.outcome.status === 'answered'));

    const convApi = cap.context.use('conversations');
    for (const r of [rChat, rProbe, rGrep, rWrite]) {
      const ev = await convApi.completionEvidence(convId, r.requestId);
      assert.ok(ev);
      assert.deepEqual(ev.gaps, []);
      assert.equal(ev.continuationCount, 0);
    }
  });
});

test('evidence: unit extractor tracks sourcesRead and unresolvedAsks accurately', () => {
  const entries: EntryRecord[] = [
    {
      id: 10 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          stopReason: 'toolUse',
          timestamp: 1000,
          content: [
            { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'options/a.txt' } },
            { type: 'toolCall', id: 'g1', name: 'grep', arguments: { pattern: 'foo', path: 'src' } },
            { type: 'toolCall', id: 'f1', name: 'find', arguments: { pattern: '*.ts' } },
            { type: 'toolCall', id: 'w1', name: 'web_fetch', arguments: { url: 'https://example.test/spec' } },
            { type: 'toolCall', id: 'm1', name: 'memory_recall', arguments: { query: 'Atlas' } },
            { type: 'toolCall', id: 's1', name: 'session_search', arguments: { query: 'deploy' } },
            { type: 'toolCall', id: 'a1', name: 'ask_owner', arguments: { question: 'Ship now?' } },
          ],
        },
      ] as never,
    },
    {
      id: 11 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.tool-result',
      model: [
        { role: 'toolResult', toolCallId: 'r1', toolName: 'read', isError: false, timestamp: 1001, content: [] },
        { role: 'toolResult', toolCallId: 'g1', toolName: 'grep', isError: false, timestamp: 1002, content: [] },
        { role: 'toolResult', toolCallId: 'f1', toolName: 'find', isError: false, timestamp: 1003, content: [] },
        { role: 'toolResult', toolCallId: 'w1', toolName: 'web_fetch', isError: true, timestamp: 1004, content: [] },
        { role: 'toolResult', toolCallId: 'm1', toolName: 'memory_recall', isError: false, timestamp: 1005, content: [] },
        { role: 'toolResult', toolCallId: 's1', toolName: 'session_search', isError: false, timestamp: 1006, content: [] },
        { role: 'toolResult', toolCallId: 'a1', toolName: 'ask_owner', isError: true, timestamp: 1007, content: [] },
      ] as never,
    },
  ];

  const { evidence } = extractTurnCompletionEvidence({
    requestId: 'req-unit',
    ownerMessage: 'Inspect everything.',
    entries,
    candidateAnswerText: 'Inspected all sources.',
    lastAnswerEntryId: 12,
    now: 2000,
  });

  assert.deepEqual(
    evidence.sourcesRead.map(s => [s.toolName, s.target, s.ok]),
    [
      ['read', 'options/a.txt', true],
      ['grep', 'foo (src)', true],
      ['find', '*.ts', true],
      ['web_fetch', 'https://example.test/spec', false],
      ['memory_recall', 'Atlas', true],
      ['session_search', 'deploy', true],
    ],
  );
  assert.equal(evidence.filesEdited.length, 0);
  assert.equal(evidence.unresolvedAsks.length, 1);
  assert.equal(evidence.unresolvedAsks[0]!.state, 'aborted');
  assert.ok(evidence.gaps.includes('unresolved_ask'));
});

test('H15: durable subagentFileChanges preserve verification ordering across repeated waits and capture notification-only shared edits', () => {
  const entriesWithLateWait: EntryRecord[] = [
    {
      id: 12 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          stopReason: 'toolUse',
          timestamp: 1200,
          content: [{ type: 'toolCall', id: 'v1', name: 'bash', arguments: { command: 'pnpm test' } }],
        },
      ] as never,
    },
    {
      id: 13 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'v1',
          toolName: 'bash',
          isError: false,
          timestamp: 1300,
          content: [],
          details: { exitCode: 0 },
        },
      ] as never,
    },
    {
      id: 14 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          stopReason: 'toolUse',
          timestamp: 1400,
          content: [{ type: 'toolCall', id: 'w-repeat', name: 'wait_agent', arguments: { targets: ['a1'] } }],
        },
      ] as never,
    },
    {
      id: 15 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'w-repeat',
          toolName: 'wait_agent',
          isError: false,
          timestamp: 1500,
          content: [],
          details: {
            status: { a1: { status: 'completed', last_agent_message: 'done', changedFiles: ['src/app.ts'] } },
            timed_out: false,
            changedFiles: ['src/app.ts'],
          },
        },
      ] as never,
    },
  ];

  const { evidence: evRepeat } = extractTurnCompletionEvidence({
    requestId: 'req-1',
    ownerMessage: 'Fix src/app.ts and run pnpm test.',
    entries: entriesWithLateWait,
    candidateAnswerText: 'Fixed src/app.ts and pnpm test passed.',
    lastAnswerEntryId: 16,
    subagentFileChanges: [
      {
        id: 1,
        agentId: 'a1',
        agentPath: '/root/a1',
        turnNumber: 1,
        originRequestId: 'req-1',
        parentEntryId: 10,
        changedAt: 1000,
        filePath: 'src/app.ts',
        toolName: 'edit',
      },
    ],
    now: 2000,
  });
  assert.equal(evRepeat.filesEdited.length, 1, 'repeated wait must not duplicate edits');
  assert.equal(evRepeat.filesEdited[0]?.entryId, 10, 'edit entryId must match durable application order');
  assert.equal(evRepeat.staleVerification, false, 'late wait_agent must not mark prior verification stale');
  assert.deepEqual(evRepeat.gaps, []);

  // Notification-only shared edit with zero wait_agent calls in turn entries still counts as a real edit!
  const { evidence: evNotifyOnly } = extractTurnCompletionEvidence({
    requestId: 'req-2',
    ownerMessage: 'Fix src/app.ts.',
    entries: [],
    candidateAnswerText: 'Fixed src/app.ts.',
    lastAnswerEntryId: 20,
    subagentFileChanges: [
      {
        id: 2,
        agentId: 'a2',
        agentPath: '/root/a2',
        turnNumber: 1,
        originRequestId: 'req-2',
        parentEntryId: 18,
        changedAt: 1800,
        filePath: 'src/app.ts',
        toolName: 'write',
      },
    ],
    now: 2500,
  });
  assert.equal(evNotifyOnly.filesEdited.length, 1);
  assert.equal(evNotifyOnly.filesEdited[0]?.displayPath, 'src/app.ts');
  assert.deepEqual(evNotifyOnly.gaps, []);

  // Cross-turn wait on an old completed agent (zero file changes for req-3) MUST NOT count old edits!
  const { evidence: evCrossTurn } = extractTurnCompletionEvidence({
    requestId: 'req-3',
    ownerMessage: 'Fix src/other.ts.',
    entries: entriesWithLateWait.slice(2),
    candidateAnswerText: 'Fixed src/other.ts.',
    lastAnswerEntryId: 30,
    subagentFileChanges: [],
    now: 3000,
  });
  assert.equal(evCrossTurn.filesEdited.length, 0);
  assert.ok(evCrossTurn.gaps.includes('required_edit_or_verification_missing'));
});

test('evidence: wivyn.turn-evidence survives Core reopen and stays isolated across fork', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-reopen-fork-');
    const project = await createCacheProject(root);
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (prompt.includes('TURN_ONE')) {
        if (tools.length === 0) {
          respondTools(response, { id: 'r-one', name: 'read', arguments: { path: 'cache.mjs' } });
          return;
        }
        respondText(response, 'Read cache.mjs in turn one.');
        return;
      }
      if (prompt.includes('BRANCH_EDIT') && !tools.length) {
        respondTools(response, { id: 'branch-edit', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', 'branch-v2') } });
        return;
      }
      if (prompt.includes('BRANCH_TWO') || prompt.includes('BRANCH_EDIT')) {
        respondText(response, 'Branch reply.');
        return;
      }
      if (prompt.startsWith('Fix cache.mjs') && !tools.length) {
        respondTools(response, { id: 'future-edit', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', 'future') } });
      } else if (prompt.startsWith('Fix cache.mjs') && tools.length === 1) {
        respondTools(response, { id: 'future-shell', name: 'bash', arguments: { command: 'echo future > future.txt' } });
      } else respondText(response, 'Parent second reply.');
    });

    const cap1 = createContextCapture('ev-cap-1');
    const core1 = await scenarioCore(root, { env: server.env(), extra: [cap1.module] });
    const convId = await core1.root();
    await core1.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    const req1 = submission(convId, 'TURN_ONE: inspect cache.mjs only.');
    await core1.conversations.submit(req1);
    await settled(core1, convId);
    // Allow onRunEnd microtask to persist wivyn.turn-evidence
    await new Promise(resolve => setTimeout(resolve, 100));
    await core1.close();

    // Reopen Core and confirm evidence survived restart
    const cap2 = createContextCapture('ev-cap-2');
    const core2 = await scenarioCore(root, { env: server.env(), extra: [cap2.module] });
    const evAfterReopen = await cap2.context.use('conversations').completionEvidence(convId, req1.requestId);
    assert.ok(evAfterReopen);
    assert.equal(evAfterReopen.sourcesRead.length, 1);
    assert.equal(evAfterReopen.sourcesRead[0]!.target, 'cache.mjs');

    const future = submission(convId, 'Fix cache.mjs and verify it.');
    await core2.conversations.submit(future);
    assert.equal((await settled(core2, convId)).turns.at(-1)?.status, 'answered');
    const doc = async (id: string) => cap2.context.harness().snapshot(
      TurnEvidenceDoc, (await cap2.context.use('conversations').resolve(id)).id, BACKGROUND_CONTEXT,
    );
    await until(async () => (await doc(convId))?.turns.some(row => row.requestId === future.requestId) ?? false);
    const parentEvidence = (await doc(convId))?.turns.find(row => row.requestId === future.requestId);
    assert.deepEqual(parentEvidence?.gaps, ['unverified_changes']);
    assert.equal(parentEvidence?.continuationCount, 0);

    // Fork at req1, then submit distinct turns on fork vs parent -> evidence stays branch-isolated
    const forked = await core2.conversations.fork({ conversationId: convId, requestId: req1.requestId });
    assert.equal((await doc(forked.conversationId))?.turns.some(row => row.requestId === future.requestId), false);
    assert.deepEqual((await doc(forked.conversationId))?.settlements, []);
    const reused = { ...submission(forked.conversationId, 'BRANCH_EDIT'), requestId: future.requestId };
    await core2.conversations.submit(reused);
    await settled(core2, forked.conversationId);
    const branchEvidence = await cap2.context.use('conversations').completionEvidence(forked.conversationId, reused.requestId);
    const changes = cap2.context.use('changes');
    const parentFuture = (await changes.turns(convId)).find(turn => turn.requestId === reused.requestId);
    const branchReused = (await changes.turns(forked.conversationId)).find(turn => turn.requestId === reused.requestId);
    assert.ok(parentFuture?.files.length && parentFuture.shellPaths?.length);
    assert.ok(branchReused && branchReused.files.length === 1 && !branchReused.shellPaths?.length);
    const parentBase = parentFuture.files[0]!.baseline;
    const branchBase = branchReused.files[0]!.baseline;
    assert.equal(parentBase.kind, 'file');
    assert.equal(branchBase.kind, 'file');
    assert.notEqual(branchBase.sha256, parentBase.sha256, 'reused requestId on fork must capture fresh baseline');
    assert.equal(branchEvidence?.hasUnknownShellEffects, false);
    assert.equal(branchEvidence?.continuationCount, 0);
    assert.equal(branchEvidence?.lastFingerprint, null);
    const reqBranch = submission(forked.conversationId, 'BRANCH_TWO');
    await core2.conversations.submit(reqBranch);
    await settled(core2, forked.conversationId);

    assert.equal(
      await cap2.context.use('conversations').completionEvidence(convId, reqBranch.requestId),
      undefined,
      'forked branch turn evidence must never leak into parent conversation',
    );
    assert.ok(
      await cap2.context.use('conversations').completionEvidence(forked.conversationId, reqBranch.requestId),
    );

    // Rewind parent to req1 after a second parent turn -> rewound branch excludes parent's second-turn evidence
    const reqParent2 = submission(convId, 'PARENT_SECOND');
    await core2.conversations.submit(reqParent2);
    await settled(core2, convId);
    const preview = await core2.rewind.preview({ conversationId: convId, requestId: reqParent2.requestId });
    const rewound = await core2.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: reqParent2.requestId,
      previewToken: preview.previewToken,
      mode: 'conversation_only',
    });
    assert.equal(
      await cap2.context.use('conversations').completionEvidence(rewound.forkedConversationId, reqParent2.requestId),
      undefined,
      'rewound conversation must not retain future turn evidence',
    );
    assert.equal((await doc(rewound.forkedConversationId))?.turns.some(row => row.requestId === reqParent2.requestId), false);
    await core2.close();
  });
});

test('honest review settlement: review-invalid and review-timeout settle failed, exclude finalAnswerEntryIds, and suppress completed notifications', async () => {
  for (const mode of ['invalid', 'timeout'] as const) {
    await withScope(async () => {
      const root = await scenarioRoot(`wivyn-ev-review-${mode}-`);
      const cap = createContextCapture(`cap-${mode}`);
      const gate = createReviewGate(({ index }) =>
        index === 0 ? { label: `rev-${mode}`, mode, ...(mode === 'timeout' ? { timeoutMs: 40 } : {}) } : undefined,
      );
      const server = await trackedGateway((_body, response, index) => {
        if (!index) respondTools(response, {
          id: 'edit', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', 'updated') },
        });
        else respondText(response, `Unverified candidate for ${mode}.`);
      });
      const core = await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] });
      const convId = await core.root();
      await core.conversations.update({ action: 'project', conversationId: convId, cwd: await createCacheProject(root) });
      const req = submission(convId, 'Fix cache.mjs and verify it.');
      await core.conversations.submit(req);
      await gate.waitFor();
      const snap = await settled(core, convId);
      await new Promise(resolve => setTimeout(resolve, 100));

      assert.equal(outcomes(snap)[0]?.outcome.status, 'failed');
      const convApi = cap.context.use('conversations');
      assert.equal(server.requests.length, 2);
      assert.deepEqual((await convApi.completionEvidence(convId, req.requestId))?.gaps, ['unverified_changes']);
      const reqResult = await convApi.requestResult(convId, req.requestId);
      assert.equal(reqResult.status, 'failed');
      assert.equal(reqResult.finalAnswer, undefined);
      assert.equal(reqResult.reply, '');

      const conv = await convApi.resolve(convId);
      const classified = await convApi.classifyNativeConversation(conv.id);
      assert.ok(classified);
      assert.equal(classified.classification.finalAnswerEntryIds.size, 0);
      assert.equal(classified.classification.failedReviewAnswerEntryIds.size, 1);

      const completedNotices = core.events.filter(
        e =>
          e.module === 'notifications' &&
          e.event === 'posted' &&
          (e.payload as { kind?: string } | undefined)?.kind === 'completed',
      );
      assert.equal(completedNotices.length, 0, `${mode} review must not emit completed notification`);
    });
  }

  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-review-cancel-');
    const cap = createContextCapture('cap-cancel');
    const started = barrier();
    const gate = createReviewGate(
      ({ index }) => (index === 0 ? { label: 'rev-cancel', mode: 'wait' } : undefined),
      { onReviewStart: () => started.resolve() },
    );
    const server = await trackedGateway((_body, response) => {
      respondText(response, 'Cancelled review candidate.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] });
    const convId = await core.root();
    const req = submission(convId, 'Trigger cancelled review.');
    await core.conversations.submit(req);
    await started.promise;
    await core.conversations.cancel({ conversationId: convId, requestId: req.requestId });
    const snap = await settled(core, convId);
    assert.equal(outcomes(snap)[0]?.outcome.status, 'cancelled');
    const reqResult = await cap.context.use('conversations').requestResult(convId, req.requestId);
    assert.equal(reqResult.status, 'cancelled');
    assert.equal(reqResult.finalAnswer, undefined);
    assert.equal(reqResult.reply, '');
  });
});


test('evidence: ordinary todo/chat/prose turns do not trigger false required_edit_or_verification_missing gaps', () => {
  const todoProgress = extractTurnCompletionEvidence({
    requestId: 'req-todo-go-on',
    ownerMessage: 'Go on.',
    entries: [],
    candidateAnswerText: 'Fixed.',
    lastAnswerEntryId: 10,
    now: 1000,
  });
  assert.deepEqual(todoProgress.evidence.gaps, []);

  const proseFixed = extractTurnCompletionEvidence({
    requestId: 'req-prose',
    ownerMessage: 'Explain fixed-point arithmetic.',
    entries: [],
    candidateAnswerText: 'A fixed-point representation uses a fixed number of fractional bits.',
    lastAnswerEntryId: 11,
    now: 1000,
  });
  assert.deepEqual(proseFixed.evidence.gaps, []);

  const readOnly = extractTurnCompletionEvidence({
    requestId: 'req-readonly',
    ownerMessage: 'Investigate cache.mjs. Do not modify files.',
    entries: [],
    candidateAnswerText: 'The bug was fixed in an upstream release.',
    lastAnswerEntryId: 12,
    now: 1000,
  });
  assert.deepEqual(readOnly.evidence.gaps, []);

  const directFalseFix = extractTurnCompletionEvidence({
    requestId: 'req-false-fix',
    ownerMessage: 'Fix cache.mjs.',
    entries: [],
    candidateAnswerText: 'Fixed.',
    lastAnswerEntryId: 13,
    now: 1000,
  });
  assert.deepEqual(directFalseFix.evidence.gaps, ['required_edit_or_verification_missing']);

  const concreteFalseFix = extractTurnCompletionEvidence({
    requestId: 'req-concrete-false-fix',
    ownerMessage: 'Please handle cache.mjs.',
    entries: [],
    candidateAnswerText: 'I fixed cache.mjs and updated the export.',
    lastAnswerEntryId: 14,
    now: 1000,
  });
  assert.deepEqual(concreteFalseFix.evidence.gaps, ['required_edit_or_verification_missing']);
});


test('evidence: an omitted check is recorded without continuing the turn', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-unverified-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'apply_patch',
          arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';\n") },
        });
        return;
      }
      respondText(response, 'Updated cache.mjs.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const convId = await core.root();
    await core.conversations.update({ action: 'project', conversationId: convId, cwd: project });
    const req = submission(convId, 'Fix cache.mjs so node check.mjs passes, then verify it.');
    await core.conversations.submit(req);
    const snap = await settled(core, convId);
    assert.equal(outcomes(snap)[0]?.outcome.status, 'answered');
    assert.equal(server.requests.length, 2);

    const evidence = await cap.context.use('conversations').completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.filesEdited.length, 1);
    assert.equal(evidence.lastPassingVerificationEntryId, null);
    assert.equal(evidence.continuationCount, 0);
    assert.ok(evidence.gaps.includes('unverified_changes'));
  });
});

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('a continuation abandoned for queued input or reset leaves the Pi answer final', async () => {
  for (const mode of ['steer', 'followUp', 'reset'] as const) {
    await withScope(async () => {
      const cap = createContextCapture();
      const ready = barrier();
      const release = barrier();
      const server = await trackedGateway(async (_body, response, index) => {
        if (index === 0) {
          ready.resolve();
          await release.promise;
        }
        respondText(response, index ? 'New answer.' : 'Fixed cache.mjs and verified it.');
      });
      const core = await scenarioCore(await scenarioRoot('ev-queued-'), { env: server.env(), extra: [cap.module] });
      const id = await core.root();
      const request = submission(id, 'Fix cache.mjs and verify it.');
      await core.conversations.submit(request);
      await ready.promise;
      const api = cap.context.use('conversations');
      if (mode === 'reset') await (await api.resolve(id)).reset('New context.', BACKGROUND_CONTEXT);
      else await core.conversations.submit(submission(id, 'New question.', mode));
      release.resolve();
      const snap = await settled(core, id);
      assert.equal(snap.turns.find(turn => turn.requestId === request.requestId)?.status, 'answered', mode);
      assert.equal((await api.requestResult(id, request.requestId)).finalAnswer, 'Fixed cache.mjs and verified it.');
      const classified = await api.classifyNativeConversation((await api.resolve(id)).id);
      assert.equal(classified?.classification.feedbackRecords[0]?.status, 'abandoned');
      assert.equal(server.requests.length, mode === 'reset' ? 1 : 2);
    });
  }
});

test('consumed steer replaces repair obligations in both directions', async () => {
  for (const withdraw of [true, false]) {
    await withScope(async () => {
      const ready = barrier();
      const release = barrier();
      const root = await scenarioRoot('ev-steer-');
      const server = await trackedGateway(async (_body, response, index) => {
        if (!index) {
          ready.resolve();
          await release.promise;
          respondTools(response, { id: 'read', name: 'read', arguments: { path: 'cache.mjs' } });
        } else respondText(response, 'The cache is stale.');
      });
      const core = await scenarioCore(root, { env: server.env() });
      const id = await core.root();
      await core.conversations.update({ action: 'project', conversationId: id, cwd: await createCacheProject(root) });
      const repair = 'Fix cache.mjs and verify it.';
      const explain = '先不要修改，只解释原因。';
      await core.conversations.submit(submission(id, withdraw ? repair : explain));
      await ready.promise;
      const steer = submission(id, withdraw ? explain : repair, 'steer');
      await core.conversations.submit(steer);
      release.resolve();
      const snap = await settled(core, id);
      assert.equal(snap.turns.find(turn => turn.requestId === steer.requestId)?.status, withdraw ? 'answered' : 'failed');
      assert.equal(server.requests.length, withdraw ? 2 : 3);
    });
  }
});

test('faulted review without feedback cannot settle answered after reopen', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-fault-');
    const gate = createReviewGate(() => ({ mode: 'accept', label: 'fault' }), {
      onReviewStart() { throw new Error('injected review fault'); },
    });
    const server = await trackedGateway((_body, response) => respondText(response, 'Candidate.'));
    const core = await scenarioCore(root, { env: server.env(), extra: [gate.module] });
    const id = await core.root();
    await core.conversations.submit(submission(id, 'Review.'));
    assert.equal((await settled(core, id)).turns[0]?.status, 'failed');
    await core.close();
    const reopened = await scenarioCore(root, { env: server.env() });
    assert.equal((await settled(reopened, id)).turns[0]?.status, 'failed');
  });
});

async function crashReview(root: string, stage: string) {
  const child = spawn(process.execPath, [
    '--import', 'tsx', '--conditions=development', join(import.meta.dirname, '../../testing/restart-limit-crash.ts'), root, stage,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  trackChildProcess(child);
  let errors = '';
  child.stderr.on('data', chunk => { errors += String(chunk); });
  const signal = await new Promise(resolve => child.once('close', (_code, killed) => resolve(killed)));
  assert.equal(signal, 'SIGKILL', stage + errors);
}

test('orphaned review after a crash cannot promote the waiting candidate', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-orphan-');
    await crashReview(root, 'review');
    const server = await trackedGateway((_body, response) => respondText(response, 'Unexpected replay.'));
    const cap = createContextCapture();
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const harness = cap.context.harness();
    const review = await harness.commit(async tx =>
      (await tx.scanTasks({ kind: 'wivyn.eval.review' }, 1)).items[0], BACKGROUND_CONTEXT);
    assert.ok(review);
    await harness.abortTask(review.id, BACKGROUND_CONTEXT);
    const snap = await settled(core, await core.root());
    assert.equal((await harness.getTask(review.id, BACKGROUND_CONTEXT))?.state.outcome?.status, 'orphaned');
    assert.equal(snap.turns[0]?.status, 'failed');
  });
});

test('restart limit survives a second SIGKILL at input settlement before onRunEnd', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-crash-');
    for (const stage of ['yield', 'done']) {
      await crashReview(root, stage);
    }
    const server = await trackedGateway((_body, response) => respondText(response, 'Unexpected replay.'));
    const cap = createContextCapture();
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    const snap = await settled(core, id);
    assert.equal(snap.turns[0]?.status, 'failed');
    const native = await cap.context.use('conversations').resolve(id);
    const doc = await cap.context.harness().snapshot(TurnEvidenceDoc, native.id, BACKGROUND_CONTEXT);
    assert.equal(doc?.settlements[0]?.reason, 'restart_limit');
    // Simulate eviction of old overrides and reopen with a cold projection cache.
    await native.commit(async tx => {
      (await tx.doc(TurnEvidenceDoc, native.id)).settlements = [];
    }, BACKGROUND_CONTEXT);
    await core.close();
    const reopened = await scenarioCore(root, { env: server.env() });
    assert.equal((await settled(reopened, id)).turns[0]?.status, 'failed');
    assert.equal(server.requests.length, 0);
  });
});

test('pending continuation rebuilds live asks and real path/error recall evidence', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-live-');
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (!index) respondText(response, 'Fixed cache.mjs.');
      else if (index === 1) respondTools(response,
        { id: 'path', name: 'memory_recall', arguments: { path: 'workstream/atlas' } },
        { id: 'invalid', name: 'memory_recall', arguments: {} },
        { id: 'bad-ask', name: 'ask_owner', arguments: {} });
      else if (index === 2) respondTools(response,
        { id: 'ask', name: 'ask_owner', arguments: { question: 'Which cache?' } },
        { id: 'other', name: 'ask_owner', arguments: { question: 'Which branch?' } });
      else respondText(response, 'Still investigating.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    const req = submission(id, 'Fix cache.mjs and verify it.');
    await core.conversations.submit(req);
    const evidence = () => cap.context.use('conversations').completionEvidence(id, req.requestId);
    await until(async () => (await evidence())?.unresolvedAsks.some(ask => ask.callId === 'ask' && ask.state === 'waiting') ?? false);
    assert.deepEqual((await evidence())?.sourcesRead.map(item => [item.target, item.ok]).sort(), [['', false], ['workstream/atlas', true]]);
    await core.ask.answer({ conversationId: id, callId: 'ask', answer: 'Atlas' });
    await until(async () => (await evidence())?.unresolvedAsks.some(ask => ask.callId === 'other' && ask.state === 'waiting') ?? false);
    assert.deepEqual((await evidence())?.unresolvedAsks.map(ask => ask.callId), ['other']);
    await core.ask.answer({ conversationId: id, callId: 'other', answer: 'main' });
    await settled(core, id);
    assert.deepEqual((await evidence())?.unresolvedAsks, []);
  });
});

test('probe, failed check, shell mutation and tracked file state are independent evidence', async () => {
  const fix = 'printf "export const result = \'recovered\';\\n" > cache.mjs';
  const check = 'node check.mjs';
  for (const [commands, expected] of [
    [['cat cache.mjs'], 'required_edit_or_verification_missing'],
    [[check], 'required_edit_or_verification_missing'],
    [[fix], 'unverified_changes'],
    [[fix, 'exit 7'], 'unverified_changes'],
    [[fix, check], undefined],
    [['write', check, 'date'], undefined],
    [['write', check, 'printf broken > cache.mjs; sleep 5'], 'stale_verification'],
    [['write', check, 'rm cache.mjs && ln -s check.mjs cache.mjs'], 'stale_verification'],
    [['write', check, 'rm cache.mjs && mkdir cache.mjs'], 'stale_verification'],
    [['write', check, 'chmod 000 cache.mjs'], 'stale_verification'],
    [['write', check, 'cat check.mjs > cache.mjs'], 'stale_verification'],
  ] as const) {
    await withScope(async () => {
      const root = await scenarioRoot('ev-shell-');
      const cap = createContextCapture();
      const server = await trackedGateway((_body, response, index) => {
        const command = commands[index];
        if (command === 'write') respondTools(response, {
          id: 'write', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';") },
        });
        else if (command) respondTools(response, { id: 'bash' + index, name: 'bash', arguments: { command, ...(command.includes('sleep') ? { timeout: 0.3 } : {}) } });
        else respondText(response, 'Fixed cache.mjs and verified it.');
      });
      const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
      const id = await core.root();
      const cwd = await createCacheProject(root);
      await core.conversations.update({ action: 'project', conversationId: id, cwd });
      const request = submission(id, 'Fix cache.mjs and verify it with node check.mjs.');
      try {
        await core.conversations.submit(request);
        const snap = await settled(core, id);
        const evidence = await cap.context.use('conversations').completionEvidence(id, request.requestId);
        if (commands.at(-1) === 'exit 7') assert.equal(evidence?.verifications.at(-1)?.exitCode, 7);
        if (commands.at(-1)?.includes('sleep')) assert.equal(evidence?.verifications.at(-1)?.exitStatus, 'failed');
        assert.deepEqual(evidence?.gaps, expected ? [expected] : [], JSON.stringify(commands));
        const missingEdit = expected === 'required_edit_or_verification_missing';
        assert.equal(snap.turns[0]?.status, missingEdit ? 'failed' : 'answered');
        assert.equal(server.requests.length, commands.length + (missingEdit ? 2 : 1));
      } finally {
        await chmod(join(cwd, 'cache.mjs'), 0o644).catch(() => {});
      }
    });
  }
});

type Call = { name: string; args: object; details?: object; failed?: boolean };

function extractRounds(rounds: Call[][], ownerMessage = 'Fix cache.mjs and run pnpm test.', candidateAnswerText = 'Fixed and verified.') {
  const entries: EntryRecord[] = [];
  for (const calls of rounds) {
    const id = entries.length + 1;
    const content = calls.map((call, i) => ({ type: 'toolCall', name: call.name, id: id + '-' + i, arguments: call.args }));
    entries.push({ id: id as EntryId, conversationId: 1 as never, kind: 'pi.assistant', model: [{ role: 'assistant', content }] as never });
    for (const [i, call] of calls.entries()) {
      entries.push({ id: (entries.length + 1) as EntryId, conversationId: 1 as never, kind: 'pi.tool-result',
        model: [{ role: 'toolResult', toolCallId: content[i]!.id, toolName: call.name, details: call.details, isError: call.failed }] as never });
    }
  }
  return extractTurnCompletionEvidence({ requestId: 'rounds', ownerMessage, entries, candidateAnswerText, lastAnswerEntryId: null, now: 0 }).evidence;
}

test('only the latest matching executable check can verify an edit', () => {
  const write = { name: 'write', args: { path: 'cache.mjs' } };
  const bash = (command: string, failed = false) => ({ name: 'bash', args: { command }, failed });
  for (const checks of [
    [bash('echo "test passed"')], [bash('pnpm lint'), bash('pnpm test', true)],
    [bash('pnpm test'), bash('pnpm test', true)], [bash('pnpm test || true')], [bash('pnpm test other')],
  ]) {
    assert.deepEqual(extractRounds([[write], ...checks.map(call => [call])]).gaps, ['unverified_changes']);
  }
  assert.deepEqual(extractRounds([[write], [bash('pnpm test', true)], [bash('pnpm test')]]).gaps, []);
  assert.deepEqual(extractRounds([[write], [bash('pnpm test other')]], 'Fix it and run `pnpm test cache`.').gaps, ['unverified_changes']);
});

test('verification must start after edits and a process must exit with a numeric zero', () => {
  const write = { name: 'write', args: { path: 'cache.mjs' } };
  const command = 'pnpm test';
  const id = 'p-12345678';
  const start = { name: 'process_start', args: { command }, details: { id, command, status: 'running' } };
  const output = { name: 'process_output', args: { id }, details: { id, command, status: 'exited', exitCode: 0 } };
  assert.equal(extractRounds([[write, { name: 'bash', args: { command } }]]).staleVerification, true);
  assert.equal(extractRounds([[start], [write], [output]]).staleVerification, true);
  assert.deepEqual(extractRounds([[write], [output]]).gaps, ['unverified_changes']);
  assert.deepEqual(extractRounds([[write], [start], [output]]).gaps, []);
  assert.deepEqual(extractRounds([[write], [start], [{ ...output, name: 'write_stdin' }]]).gaps, []);
  assert.deepEqual(extractRounds([[write], [{ ...start, details: output.details }]]).gaps, []);
  const killed = { ...output, details: { ...output.details, exitCode: null, signal: 'SIGTERM' } };
  assert.deepEqual(extractRounds([[write], [start], [killed]]).gaps, ['unverified_changes']);
});

test('quoted repairs, translation, todos, explanation and negation each take one request', async () => {
  await withScope(async () => {
    const server = await trackedGateway((_body, response) => respondText(response, 'OK.'));
    const core = await scenarioCore(await scenarioRoot('ev-chat-'), { env: server.env() });
    const id = await core.root();
    for (const text of ['Update my todo list: fix the parser and run tests tomorrow.', 'Add to my todo list: fix cache.mjs and verify.',
      'Can you explain why this fix makes the test fail?', 'Can you explain how to diagnose and fix this failing test?',
      '如何排查并修复这个测试问题？', 'Translate "fix and test the parser" into Chinese.',
      'Add a todo to fix the bug and run tests tomorrow.', 'Explain how to fix a failing test.',
      '请记录明天修复并测试缓存问题的待办。', 'Fix cache.mjs. Do not run tests.']) {
      const before = server.requests.length;
      await core.conversations.submit(submission(id, text));
      assert.equal((await settled(core, id)).turns.at(-1)?.status, 'answered', text);
      assert.equal(server.requests.length - before, 1);
    }
  });
});

test('repair targets and investigation prefixes do not suppress requested checks', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-intent-');
    const server = await trackedGateway((_body, response) => respondText(response, 'Done.'));
    const core = await scenarioCore(root, { env: server.env() });
    const id = await core.root();
    for (const prompt of ['修复翻译模块并运行测试验证。', '修复待办列表并验证。', 'Fix the translation bug and run pnpm test.',
      'Translation bug: fix it and run pnpm test.', 'Fix translate and test it.',
      'Investigate why the cache fails, then fix it and verify it.', '修复如何使用页面并测试。',
      'Fix cache.mjs; right now no tests pass, run pnpm test.']) {
      const before = server.requests.length;
      await core.conversations.submit(submission(id, prompt));
      assert.equal((await settled(core, id)).turns.at(-1)?.status, 'failed', prompt);
      assert.equal(server.requests.length - before, 2);
    }
  });
});

test('precheck read failure rejects the candidate durably before any regular review task', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('ev-precheck-');
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (!index) respondTools(response, { id: 'write', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', 'edited') } });
      else respondText(response, 'Verified.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    await core.conversations.update({ action: 'project', conversationId: id, cwd: await createCacheProject(root) });
    const changes = cap.context.use('changes');
    const original = changes.turns;
    let injected = false;
    changes.turns = async key => {
      changes.turns = original;
      injected = true;
      throw new Error('injected changes read failure ' + key);
    };
    await core.conversations.submit(submission(id, 'Fix cache.mjs and verify.'));
    assert.equal((await settled(core, id)).turns[0]?.status, 'failed');
    assert.ok(injected);
    assert.equal(server.requests.length, 2);
    await core.close();
    const reopened = await scenarioCore(root, { env: server.env() });
    assert.equal((await settled(reopened, id)).turns[0]?.status, 'failed');
  });
});

test('command syntax affects observed gaps but never triggers a continuation', async () => {
  for (const [prompt, commands, expected] of [
    ['Fix and verify.', ['pytest -h'], 'unverified_changes'],
    ['Fix and verify.', ['pytest --help'], 'unverified_changes'],
    ['Fix and verify.', ['pnpm test || true'], 'unverified_changes'],
    ['Fix and verify.', ['pnpm test; echo $?'], 'unverified_changes'],
    ['Fix and verify.', ['pnpm test | cat'], 'unverified_changes'],
    ['Fix and verify.', ['pytest --collect-only'], 'unverified_changes'],
    ['Fix and verify.', ['vitest list'], 'unverified_changes'],
    ['Fix and verify.', ['go test -list .'], 'unverified_changes'],
    ['Fix and verify with `python -m pytest`.', ['python -m pytest', 'pnpm lint'], 'unverified_changes'],
    ['Fix and verify with `./ci`.', ['pnpm lint'], 'unverified_changes'],
    ['Fix and verify with `./ci`.', ['./ci'], undefined],
    ['Fix cache.mjs so node check.mjs passes.', ['node check.mjs'], undefined],
    ['修复 cache.mjs，运行 node check.mjs 验证。', ['node check.mjs'], undefined],
    ['修复并验证 `cache.mjs`。', ['node check.mjs'], undefined],
    ['Fix translation and verify.', ['node check.mjs', 'write'], 'stale_verification'],
  ] as const) {
    await withScope(async () => {
      const root = await scenarioRoot('ev-exact-');
      const cap = createContextCapture();
      const fixtures = defineModule(() => ({
        name: 'evidence-fixtures',
        wraps: [{ all: true, wrap(tool: ModuleTool): ModuleTool {
          if (tool.name !== 'bash') return tool;
          return { ...tool, async execute(args) {
            const failed = (args as { command: string }).command === 'python -m pytest';
            return { output: [], isError: failed, details: { exitCode: failed ? 1 : 0 } };
          } };
        } }],
      }));
      const server = await trackedGateway((_body, response, index) => {
        const cmd = index ? commands[index - 1] : 'write';
        const id = 'step-' + index;
        if (cmd === 'write') respondTools(response, { id, name: 'apply_patch', arguments: { patch: addFilePatch('docs/shared.txt', id) } });
        else if (cmd) respondTools(response, { id, name: 'bash', arguments: { command: cmd } });
        else respondText(response, 'Done.');
      });
      const core = await scenarioCore(root, { env: server.env(), extra: [cap.module, fixtures] });
      const id = await core.root();
      const cwd = await createCacheProject(root);
      await mkdir(join(cwd, 'docs'));
      await writeFile(join(cwd, 'shared.txt'), 'root');
      await core.conversations.update({ action: 'project', conversationId: id, cwd });
      const req = submission(id, prompt);
      await core.conversations.submit(req);
      assert.equal((await settled(core, id)).turns[0]?.status, 'answered', prompt);
      const evidence = await cap.context.use('conversations').completionEvidence(id, req.requestId);
      assert.deepEqual(evidence?.gaps, expected ? [expected] : [], prompt);
      assert.equal(server.requests.length, commands.length + 2);
    });
  }
});

test('a later launch is required to replace a mixed batch and an explicit skip suppresses reruns', () => {
  const write = { name: 'write', args: { path: 'cache.mjs' } };
  const pass = { name: 'bash', args: { command: 'pnpm test' } };
  const fail = { ...pass, failed: true };
  for (const batch of [[pass, fail], [fail, pass]]) {
    assert.deepEqual(extractRounds([[write], batch]).gaps, ['unverified_changes']);
    assert.deepEqual(extractRounds([[write], batch, [pass]]).gaps, []);
  }
  assert.deepEqual(extractRounds([[write], [pass], [write]], 'Make this last edit. Do not run tests again.', 'Edited.').gaps, []);
  assert.deepEqual(extractRounds([[write], [pass], [write]], 'Make this last edit. Do not re-run tests.', 'Edited.').gaps, []);
  assert.deepEqual(extractRounds([[write], [pass], [write]], '做最后一次修改，不用再跑测试了。', '已修改。').gaps, []);
});

test('a consumed steer cannot borrow an earlier edit and passing check, including after evidence eviction', async () => {
  await withScope(async () => {
    const cap = createContextCapture();
    const ready = barrier();
    const release = barrier();
    const root = await scenarioRoot('ev-steer-scope-');
    const server = await trackedGateway(async (_body, response, index) => {
      if (!index) respondTools(response, { id: 'edit', name: 'apply_patch', arguments: { patch: addFilePatch('cache.mjs', "export const result = 'recovered';") } });
      else if (index === 1) respondTools(response, { id: 'check', name: 'bash', arguments: { command: 'node check.mjs' } });
      else if (index === 2) {
        ready.resolve();
        await release.promise;
        respondTools(response, { id: 'read', name: 'read', arguments: { path: 'cache.mjs' } });
      } else respondText(response, 'Done.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    await core.conversations.update({ action: 'project', conversationId: id, cwd: await createCacheProject(root) });
    const original = submission(id, 'Fix cache.mjs and verify it.');
    await core.conversations.submit(original);
    await ready.promise;
    const steer = submission(id, 'Now fix parser.mjs and verify it.', 'steer');
    await core.conversations.submit(steer);
    release.resolve();
    const snap = await settled(core, id);
    assert.equal(snap.turns.find(turn => turn.requestId === steer.requestId)?.status, 'failed');
    const api = cap.context.use('conversations');
    assert.equal((await api.completionEvidence(id, original.requestId))?.verifications[0]?.exitStatus, 'passed');
    const handle = await api.resolve(id);
    for (const evict of [false, true]) {
      if (evict) await handle.commit(async tx => { (await tx.doc(TurnEvidenceDoc, handle.id)).turns = []; }, BACKGROUND_CONTEXT);
      const evidence = await api.completionEvidence(id, steer.requestId);
      assert.deepEqual(evidence?.filesEdited, []);
      assert.deepEqual(evidence?.verifications, []);
      assert.deepEqual(evidence?.gaps, ['required_edit_or_verification_missing']);
    }
  });
});

test('Astra M3: shared subagent file edit with null parentEntryId invalidates an earlier passing parent verification', () => {
  const entries: EntryRecord[] = [
    {
      id: 10 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'Fix app.ts and run tests.', timestamp: 1 }],
    },
    {
      id: 11 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call_verify', name: 'bash', arguments: { command: 'pnpm test' } }],
          timestamp: 2,
        } as never,
      ],
    },
    {
      id: 12 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'call_verify',
          toolName: 'bash',
          details: { exitCode: 0, command: 'pnpm test' },
          content: [{ type: 'text', text: 'All tests passed.' }],
          isError: false,
          timestamp: 3,
        } as never,
      ],
    },
    {
      id: 13 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [{ role: 'assistant', content: [{ type: 'text', text: 'Fixed app.ts and tests pass.' }], timestamp: 4 } as never],
    },
  ];

  // Unknown parentEntryId (`null`) must be treated conservatively as Number.MAX_SAFE_INTEGER,
  // making the earlier verification stale.
  const { evidence: unknownOrder } = extractTurnCompletionEvidence({
    requestId: 'req-m3-null',
    ownerMessage: 'Fix app.ts and run tests.',
    entries,
    candidateAnswerText: 'Fixed app.ts and tests pass.',
    lastAnswerEntryId: 13,
    now: 100,
    subagentFileChanges: [
      {
        id: 1,
        agentId: 'agent-1',
        agentPath: '/root/worker',
        turnNumber: 1,
        originRequestId: 'req-m3-null',
        filePath: '/project/app.ts',
        toolName: 'write',
        parentEntryId: null,
        changedAt: 3,
      },
    ],
  });
  assert.equal(unknownOrder.staleVerification, true);
  assert.ok(unknownOrder.gaps.includes('stale_verification'));
  assert.equal(unknownOrder.filesEdited[0]?.entryId, Number.MAX_SAFE_INTEGER);

  // Control: when parentEntryId is known to precede verification (e.g. 10 < 11), verification remains valid.
  const { evidence: knownEarlier } = extractTurnCompletionEvidence({
    requestId: 'req-m3-known',
    ownerMessage: 'Fix app.ts and run tests.',
    entries,
    candidateAnswerText: 'Fixed app.ts and tests pass.',
    lastAnswerEntryId: 13,
    now: 100,
    subagentFileChanges: [
      {
        id: 2,
        agentId: 'agent-1',
        agentPath: '/root/worker',
        turnNumber: 1,
        originRequestId: 'req-m3-known',
        filePath: '/project/app.ts',
        toolName: 'write',
        parentEntryId: 10,
        changedAt: 2,
      },
    ],
  });
  assert.equal(knownEarlier.staleVerification, false);
  assert.deepEqual(knownEarlier.gaps, []);
});

test('a settled projection observes later durable review feedback without reopening Core', async () => {
  await withScope(async () => {
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response) => respondText(response, 'First answer.'));
    const core = await scenarioCore(await scenarioRoot('ev-late-'), { env: server.env(), extra: [cap.module] });
    const id = await core.root();
    const req = submission(id, 'Hello.');
    await core.conversations.submit(req);
    assert.equal((await settled(core, id)).turns[0]?.status, 'answered');
    const api = cap.context.use('conversations');
    const native = await api.resolve(id);
    const entries = (await native.entries({ order: 'ascending' }, 100, undefined, BACKGROUND_CONTEXT)).items;
    const answer = entries.find(entry => entry.kind === 'pi.assistant');
    assert.ok(answer?.byTaskId);
    assert.equal((await api.requestResult(id, req.requestId)).status, 'answered');
    await native.commit(async tx => {
      await tx.appendEntry(FeedbackEntry, native.id, { data: {
        producer: 'late-review', reviewTaskId: 1, generationTaskId: answer.byTaskId!,
        conversationId: id, delegationRequestId: req.requestId, runRequestIds: [req.requestId],
        candidateAnswerEntryId: answer.id, decision: 'failed', decidedAt: Date.now(),
      } });
    }, BACKGROUND_CONTEXT);
    assert.equal((await settled(core, id)).turns[0]?.status, 'failed');
    const result = await api.requestResult(id, req.requestId);
    assert.equal(result.status, 'failed');
    assert.equal(result.finalAnswer, undefined);
  });
});
