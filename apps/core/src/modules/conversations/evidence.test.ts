import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { settled } from '../../testing/core.js';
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
  trackedGateway,
} from '../../testing/harness/support.js';
import { outcomes } from '../../testing/outcomes.js';
import { extractTurnCompletionEvidence, MAX_COMPLETION_CONTINUATIONS } from './evidence.js';

async function withScope<T>(fn: () => Promise<T>): Promise<T> {
  const scope = beginScenarioScope();
  try {
    return await runInScenarioScope(scope, fn);
  } finally {
    await disposeScenarioScope(scope);
  }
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
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'recovered';\n" },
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

test('evidence: stale verification after revert triggers 1 bounded continuation and settles failed if un-reverified, or answered if re-verified', async () => {
  // Subcase A: model ignores continuation -> fails honestly after MAX_COMPLETION_CONTINUATIONS = 1
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-stale-fail-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'recovered';\n" },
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
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'stale';\n" },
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
    assert.equal(outcomes(snap)[0]?.outcome.status, 'failed');
    // 3 tool rounds + 1 initial candidate + 1 bounded continuation = 5 requests (no infinite loop!)
    assert.equal(server.requests.length, 5);

    const evidence = await cap.context.use('conversations').completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.staleVerification, true);
    assert.equal(evidence.continuationCount, MAX_COMPLETION_CONTINUATIONS);
    assert.ok(evidence.gaps.includes('stale_verification'));

    const items = await allItems(core, convId);
    const assistantMessages = items.filter(item => item.type === 'message' && item.role === 'wivyn');
    assert.ok(assistantMessages.length >= 1);
    assert.ok(
      assistantMessages.every(item => item.type === 'message' && item.answer !== 'final'),
      'rejected stale candidate answers must never be marked final',
    );
    const reqResult = await cap.context.use('conversations').requestResult(convId, req.requestId);
    assert.equal(reqResult.status, 'failed');
    assert.equal(reqResult.finalAnswer, undefined);
  });

  // Subcase B: model repairs & re-verifies on continuation -> settles answered as final!
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-stale-recover-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'recovered';\n" },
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
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'recovered'; // comment\n" },
        });
        return;
      }
      if (index === 3) {
        respondText(response, 'Updated cache.mjs after check.');
        return;
      }
      if (index === 4) {
        // Re-runs check in response to completion-gate continuation!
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
    assert.equal(evidence.continuationCount, 1);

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
            name: 'write',
            arguments: { path: 'note.txt', content: 'hello\n' },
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

test('evidence: unit extractor tracks sourcesRead, unresolvedAsks, and subagentConflicts accurately', () => {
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
            { type: 'toolCall', id: 't1', name: 'task', arguments: { kind: 'general', description: 'parallel' } },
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
        {
          role: 'toolResult',
          toolCallId: 't1',
          toolName: 'task',
          isError: false,
          timestamp: 1008,
          content: [],
          details: { conflictFiles: ['shared.txt'], stagedBranch: 'wivyn/stage-1', changedFiles: ['staged.txt'] },
        },
      ] as never,
    },
  ];

  const { evidence } = extractTurnCompletionEvidence({
    requestId: 'req-unit',
    ownerMessage: 'Inspect everything and merge.',
    entries,
    candidateAnswerText: 'Both edits merged cleanly.',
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
  // Staged dry-run changedFiles must NOT count as merged host edits!
  assert.equal(evidence.filesEdited.length, 0);
  assert.equal(evidence.unresolvedAsks.length, 1);
  assert.equal(evidence.unresolvedAsks[0]!.state, 'aborted');
  assert.equal(evidence.subagentConflicts.length, 1);
  assert.deepEqual(evidence.subagentConflicts[0]!.conflictFiles, ['shared.txt']);
  assert.ok(evidence.gaps.includes('subagent_conflict_unreported'));
  assert.ok(evidence.gaps.includes('unresolved_ask'));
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
      if (prompt.includes('BRANCH_TWO')) {
        respondText(response, 'Branch reply.');
        return;
      }
      respondText(response, 'Parent second reply.');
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

    // Fork at req1, then submit distinct turns on fork vs parent -> evidence stays branch-isolated
    const forked = await core2.conversations.fork({ conversationId: convId, requestId: req1.requestId });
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
      const server = await trackedGateway((_body, response) => {
        respondText(response, `Unverified candidate for ${mode}.`);
      });
      const core = await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] });
      const convId = await core.root();
      const req = submission(convId, `Trigger ${mode} review.`);
      await core.conversations.submit(req);
      await gate.waitFor();
      const snap = await settled(core, convId);
      await new Promise(resolve => setTimeout(resolve, 100));

      assert.equal(outcomes(snap)[0]?.outcome.status, 'failed');
      const convApi = cap.context.use('conversations');
      const reqResult = await convApi.requestResult(convId, req.requestId);
      assert.equal(reqResult.status, 'failed');
      assert.equal(reqResult.finalAnswer, undefined);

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


test('evidence: unverified edit on explicit verify request gets 1 bounded continuation and settles failed if unverified', async () => {
  await withScope(async () => {
    const root = await scenarioRoot('wivyn-ev-unverified-');
    const project = await createCacheProject(root);
    const cap = createContextCapture();
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        respondTools(response, {
          id: 'w1',
          name: 'write',
          arguments: { path: 'cache.mjs', content: "export const result = 'recovered';\n" },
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
    assert.equal(outcomes(snap)[0]?.outcome.status, 'failed');
    // 1 write + 1 initial candidate + 1 bounded continuation = 3 requests
    assert.equal(server.requests.length, 3);

    const evidence = await cap.context.use('conversations').completionEvidence(convId, req.requestId);
    assert.ok(evidence);
    assert.equal(evidence.filesEdited.length, 1);
    assert.equal(evidence.lastPassingVerificationEntryId, null);
    assert.equal(evidence.continuationCount, MAX_COMPLETION_CONTINUATIONS);
    assert.ok(evidence.gaps.includes('unverified_changes'));
  });
});
