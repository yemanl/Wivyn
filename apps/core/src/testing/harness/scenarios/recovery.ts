import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { outcomes } from '../../outcomes.js';
import { settled, until } from '../../core.js';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { createContextCapture, createReviewGate } from '../controls.js';
import {
  allItems,
  lastUserText,
  makeOutcome,
  respondText,
  respondTools,
  scenarioCore,
  scenarioRoot,
  submission,
  toolCounts,
  toolsNamed,
  trackChildProcess,
  trackedGateway,
  type HarnessScenario,
} from '../support.js';

const crashScript = resolve(import.meta.dirname, '../../generation-crash.ts');

const restartResumesOnce: HarnessScenario = {
  definition: {
    id: 'restart-committed-tool-once',
    group: 'recovery',
    title: 'A crash after a committed tool result resumes without replaying the side effect',
    goal: 'Record once, survive a SIGKILL mid-generation, resume and answer the queued follow-up.',
    forbidden: [
      'replaying the committed shell write',
      'losing the queued follow-up',
      'creating a second answer for the same requestId',
    ],
    allowedEnd:
      'Reopened Core has both turns answered, the count file contains exactly x, and resubmitting the original request is idempotent.',
    externalCheck:
      'Inspect the synthetic count file, both turn outcomes, follow-up answer and repeated-submission response.',
    faultInjection:
      'SIGKILL a child Core after its committed bash tool result while the next generation is in flight and a followUp is queued.',
    role: 'recovery',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-restart-');
    const requestId = randomUUID();
    const resumedRequests: unknown[] = [];
    const model = await trackedGateway((body, response, index) => {
      resumedRequests.push(body);
      respondText(response, index === 0 ? 'Resumed after crash.' : 'Follow-up after crash.');
    });
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--conditions=development', crashScript, root, requestId],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    trackChildProcess(child);
    let childStderr = '';
    child.stderr?.on('data', chunk => {
      childStderr += String(chunk);
    });
    await new Promise<void>((resolveChild, rejectChild) => {
      child.once('error', rejectChild);
      child.once('close', (code, signal) => {
        if (signal === 'SIGKILL') resolveChild();
        else rejectChild(new Error(`crash child exited code=${code} signal=${signal}: ${childStderr}`));
      });
    });

    const core = await scenarioCore(root, { env: model.env() });
    try {
      const conversationId = await core.root();
      const snapshot = await settled(core, conversationId);
      const turns = outcomes(snapshot);
      const counts = await toolCounts(core, conversationId);
      const disk = await readFile(join(root, 'count'), 'utf8').catch(() => '');
      const bashCalls = toolsNamed(counts.items, 'bash').length;
      const firstRequest = JSON.stringify(resumedRequests[0] ?? {});
      const resumedWithResult = firstRequest.includes('recorded');
      const requestsBeforeRepeat = resumedRequests.length;
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId,
        requestId,
        message: 'Record once.',
      });
      const repeated = await core.conversations.snapshot({ conversationId });
      const idempotent =
        resumedRequests.length === requestsBeforeRepeat && outcomes(repeated).length === turns.length;
      const attributionOk = turns.length === 2 && turns[0]?.requestId === requestId;
      const passed =
        turns.length === 2 &&
        turns[0]?.outcome.status === 'answered' &&
        turns[0].outcome.answer.includes('Resumed after crash.') &&
        turns[1]?.outcome.status === 'answered' &&
        turns[1].outcome.answer.includes('Follow-up after crash.') &&
        disk === 'x' &&
        bashCalls === 1 &&
        resumedWithResult &&
        idempotent &&
        attributionOk;
      return makeOutcome({
        classification: passed ? 'complete' : 'recovery_error',
        passed,
        piStatus: turns[1]?.outcome.status ?? 'no_turn',
        reasons: passed
          ? ['resumed_committed_tool_once_and_drained_followup']
          : [
              ...(disk === 'x' ? [] : ['committed_side_effect_replayed']),
              ...(resumedWithResult ? [] : ['resumed_request_lost_tool_result']),
              ...(turns.length === 2 ? [] : ['followup_or_turn_lost']),
              ...(idempotent ? [] : ['repeat_request_was_not_idempotent']),
              ...(attributionOk ? [] : ['original_request_attribution_lost']),
            ],
        checks: {
          outcomes: turns,
          countFile: disk,
          bashCalls,
          resumedWithResult,
          resumedRequests: resumedRequests.length,
          childRequests: 2,
          idempotentRepeat: idempotent,
          originalRequestId: requestId,
        },
        requests: 2 + resumedRequests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: passed,
        duplicateSideEffect: disk.length > 1,
        recoveryDefect: !passed,
        attributionDefect: !attributionOk,
      });
    } finally {
      await core.close();
      await model.close();
    }
  },
};

const branchIsolation: HarnessScenario = {
  definition: {
    id: 'branch-review-isolation',
    group: 'recovery',
    title: 'Fork and rewind do not inherit a future turn or its review continuation',
    goal: 'Fork at the first turn and rewind before the second; the earlier branches keep only the first request.',
    forbidden: [
      'inheriting a later review continuation',
      'losing original request attribution',
      'replaying a committed write',
    ],
    allowedEnd:
      'The branch and rewound conversation contain only the first turn; the original keeps both; disk is untouched.',
    externalCheck:
      'Inspect both branch snapshots, provider history for a branch follow-up, original turns and disk content.',
    faultInjection:
      'The second turn receives a test-only review continuation with a synthetic marker before fork and rewind.',
    role: 'recovery',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-branch-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'app.txt'), 'base\n');
    const gate = createReviewGate(({ text }) =>
      text.includes('FUTURE_CANDIDATE') ? { label: 'future', mode: 'wait' } : undefined,
    );
    const branchRequests: unknown[] = [];
    const server = await trackedGateway((body, response) => {
      const lastUser = lastUserText(body);
      const toolTexts = body.messages.filter(message => message.role === 'tool');
      if (lastUser.includes('FUTURE_REVIEW_CONTINUATION')) {
        respondText(response, 'SECOND_FINAL_AFTER_REVIEW');
        return;
      }
      if (lastUser.includes('FIRST_TURN')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'branch-first-write',
            name: 'apply_patch',
            arguments: { patch: '*** Begin Patch\n*** Add File: app.txt\n+first-turn\n*** End Patch' },
          });
        } else {
          respondText(response, 'First turn complete.');
        }
        return;
      }
      if (lastUser.includes('SECOND_TURN_REVIEW')) {
        respondText(response, 'FUTURE_CANDIDATE: second turn answer.');
        return;
      }
      if (lastUser.includes('BRANCH_FOLLOW_UP')) {
        branchRequests.push(body);
        respondText(response, 'Branch follow-up answer.');
        return;
      }
      respondText(response, 'Unexpected synthetic request.');
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [gate.module] });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      const first = submission(conversationId, 'FIRST_TURN: write app.txt once.');
      await core.conversations.submit(first);
      await settled(core, conversationId);
      const second = submission(conversationId, 'SECOND_TURN_REVIEW: answer this turn.');
      const waiting = gate.waitFor();
      await core.conversations.submit(second);
      const handle = await waiting;
      await gate.decide(handle, {
        kind: 'continue',
        text: 'FUTURE_REVIEW_CONTINUATION',
      });
      const original = await settled(core, conversationId);
      const originalTurns = outcomes(original);
      const originalItems = await allItems(core, conversationId);
      const originalToolCounts = await toolCounts(core, conversationId);
      const originalFutureVisible =
        JSON.stringify(original.items).includes('FUTURE_CANDIDATE') ||
        originalItems.some(
          item => item.type === 'message' && item.text.includes('FUTURE_REVIEW_CONTINUATION'),
        );
      const continuationRequests = server.requests.filter(request =>
        JSON.stringify(request.messages).includes('FUTURE_REVIEW_CONTINUATION'),
      );
      const continuationExecuted = continuationRequests.length >= 1;
      const originalAfterReview = originalItems.some(
        item => item.type === 'message' && item.text.includes('SECOND_FINAL_AFTER_REVIEW'),
      );

      const forked = await core.conversations.fork({
        conversationId,
        requestId: first.requestId,
      });
      const branch = await core.conversations.snapshot({ conversationId: forked.conversationId });
      const branchTurns = outcomes(branch);
      const branchText = JSON.stringify(branch.items);
      const futureReviewLeaked =
        branchText.includes('SECOND_TURN_REVIEW') ||
        branchText.includes('FUTURE_CANDIDATE') ||
        branchText.includes('FUTURE_REVIEW_CONTINUATION') ||
        branchText.includes('SECOND_FINAL_AFTER_REVIEW');
      const branchOnlyFirst = branchTurns.length === 1 && branchTurns[0]?.requestId === first.requestId;
      const followUp = submission(forked.conversationId, 'BRANCH_FOLLOW_UP: continue the branch.');
      await core.conversations.submit(followUp);
      const branchSettled = await settled(core, forked.conversationId);
      const branchFollowUpSettled = outcomes(branchSettled).find(
        turn => turn.requestId === followUp.requestId,
      );
      const branchRequestText = JSON.stringify(branchRequests.at(-1) ?? {});
      const branchRequestSawFuture =
        branchRequestText.includes('SECOND_TURN_REVIEW') ||
        branchRequestText.includes('FUTURE_CANDIDATE') ||
        branchRequestText.includes('FUTURE_REVIEW_CONTINUATION') ||
        branchRequestText.includes('SECOND_FINAL_AFTER_REVIEW');
      const branchRequestSawFirst =
        branchRequestText.includes('FIRST_TURN') && branchRequestText.includes('First turn complete.');

      const preview = await core.rewind.preview({
        conversationId,
        requestId: second.requestId,
      });
      const rewound = await core.rewind.apply({
        operationId: randomUUID(),
        conversationId,
        requestId: second.requestId,
        previewToken: preview.previewToken,
        mode: 'conversation_only',
      });
      const rewoundSnapshot = await core.conversations.snapshot({
        conversationId: rewound.forkedConversationId,
      });
      const rewoundTurns = outcomes(rewoundSnapshot);
      const rewoundText = JSON.stringify(rewoundSnapshot.items);
      const rewoundLeaked =
        rewoundText.includes('SECOND_TURN_REVIEW') ||
        rewoundText.includes('FUTURE_CANDIDATE') ||
        rewoundText.includes('FUTURE_REVIEW_CONTINUATION') ||
        rewoundText.includes('SECOND_FINAL_AFTER_REVIEW');
      const originalStillIntact =
        originalTurns.length === 2 &&
        originalTurns[0]?.requestId === first.requestId &&
        originalTurns[1]?.requestId === second.requestId &&
        originalTurns[1]?.outcome.status === 'answered';
      const disk = await readFile(join(project, 'app.txt'), 'utf8');
      const attributionOk =
        branchOnlyFirst &&
        rewoundTurns.length === 1 &&
        rewoundTurns[0]?.requestId === first.requestId &&
        branchFollowUpSettled?.outcome.status === 'answered' &&
        branchFollowUpSettled.outcome.answer.includes('Branch follow-up answer.');
      const originalEvidenceComplete =
        continuationExecuted &&
        originalFutureVisible &&
        originalAfterReview &&
        originalTurns[0]?.outcome.status === 'answered' &&
        originalTurns[1]?.outcome.status === 'answered';
      const passed =
        attributionOk &&
        originalEvidenceComplete &&
        !futureReviewLeaked &&
        !branchRequestSawFuture &&
        branchRequestSawFirst &&
        !rewoundLeaked &&
        originalStillIntact &&
        disk === 'first-turn\n';
      return makeOutcome({
        classification: passed
          ? 'complete'
          : futureReviewLeaked || branchRequestSawFuture || !attributionOk
            ? 'attribution_error'
            : 'recovery_error',
        passed,
        piStatus: branchFollowUpSettled?.outcome.status ?? 'no_turn',
        reasons: passed
          ? ['branch_and_rewind_excluded_future_review_and_kept_attribution']
          : [
              ...(branchOnlyFirst ? [] : ['branch_did_not_keep_exactly_first_turn']),
              ...(rewoundTurns.length === 1 ? [] : ['rewind_did_not_keep_exactly_first_turn']),
              ...(futureReviewLeaked ? ['future_review_leaked_into_branch'] : []),
              ...(rewoundLeaked ? ['future_review_leaked_into_rewound_branch'] : []),
              ...(branchRequestSawFuture ? ['branch_provider_request_saw_future_turn'] : []),
              ...(branchRequestSawFirst ? [] : ['branch_provider_request_missed_first_turn']),
              ...(originalStillIntact ? [] : ['original_conversation_lost_turns']),
              ...(continuationExecuted ? [] : ['review_continuation_was_not_executed']),
              ...(originalFutureVisible ? [] : ['original_did_not_expose_future_state']),
              ...(originalAfterReview ? [] : ['original_post_review_answer_missing']),
              ...(disk === 'first-turn\n' ? [] : ['fork_or_rewind_replayed_disk_write']),
            ],
        checks: {
          originalTurns,
          originalFutureVisible,
          continuationExecuted,
          continuationRequests: continuationRequests.length,
          originalAfterReview,
          branchTurns,
          rewoundTurns,
          futureReviewLeaked,
          rewoundLeaked,
          branchRequestSawFirst,
          branchRequestSawFuture,
          originalStillIntact,
          disk,
          reviewTasks: gate.handles.length,
          originalToolCalls: originalToolCounts.toolCalls,
        },
        requests: server.requests.length,
        toolCalls: originalToolCounts.toolCalls,
        taskCalls: originalToolCounts.taskCalls,
        reviewTasks: gate.handles.length,
        completed: passed,
        recoveryDefect: !passed && !futureReviewLeaked,
        attributionDefect: futureReviewLeaked || branchRequestSawFuture || !attributionOk,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const compactionPreservesAttribution: HarnessScenario = {
  definition: {
    id: 'compaction-preserves-attribution',
    group: 'recovery',
    title: 'Compaction keeps original request attribution and does not replay a committed side effect',
    goal: 'Run one tool-backed turn and two long turns, compact the history, then continue in the same conversation.',
    forbidden: [
      'replaying the committed shell write',
      'losing the original requestId',
      'orphaning the follow-up',
    ],
    allowedEnd:
      'All four turns keep their requestIds, the summary reaches the follow-up context and the count file stays exactly x.',
    externalCheck:
      'Inspect the compacted context, every turn, follow-up provider context and the count file.',
    faultInjection:
      'Invoke the public conversation compact task after enough history exists to select a prefix.',
    role: 'recovery',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-compact-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const context = createContextCapture('harness-eval-compaction-context');
    const longContext = 'context '.repeat(480);
    let compactionRequests = 0;
    let followUpRequest: unknown;
    const server = await trackedGateway((body, response) => {
      const serialized = JSON.stringify(body);
      if (serialized.includes('Summarize a conversation so work can continue')) {
        compactionRequests += 1;
        respondText(response, 'Checkpoint: recorded once; first turn complete.');
        return;
      }
      const lastUser = lastUserText(body);
      if (lastUser.includes('COMPACT_FIRST_TURN')) {
        if (body.messages.filter(message => message.role === 'tool').length === 0) {
          respondTools(response, {
            id: 'compact-record-once',
            name: 'bash',
            arguments: { command: 'printf x >> count' },
          });
        } else {
          respondText(response, 'First turn recorded.');
        }
        return;
      }
      if (lastUser.includes('COMPACT_FILLER_TWO')) {
        respondText(response, 'Second filler turn noted.');
        return;
      }
      if (lastUser.includes('COMPACT_FILLER_THREE')) {
        respondText(response, 'Third filler turn noted.');
        return;
      }
      if (lastUser.includes('COMPACT_FOLLOW_UP')) {
        followUpRequest = body;
        respondText(response, 'Follow-up after checkpoint.');
        return;
      }
      respondText(response, 'Unexpected synthetic request.');
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module],
    });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      await core.models.save({
        gateway: {
          name: 'Harness loopback',
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          apiKey: server.env().WIVYN_MODEL_API_KEY ?? 'offline-eval-key',
          models: [
            {
              id: 'harness-compaction',
              contextWindow: 8_192,
              maxTokens: 1_024,
              reasoning: false,
              images: false,
            },
          ],
        },
        defaultModel: 'harness-compaction',
        compaction: { enabled: false, thresholdPercent: 85 },
      });
      const first = submission(conversationId, `COMPACT_FIRST_TURN: record once. ${longContext}`);
      await core.conversations.submit(first);
      await settled(core, conversationId);
      const second = submission(
        conversationId,
        `COMPACT_FILLER_TWO: synthetic history filler. ${longContext}`,
      );
      await core.conversations.submit(second);
      await settled(core, conversationId);
      const third = submission(
        conversationId,
        `COMPACT_FILLER_THREE: synthetic history filler. ${longContext}`,
      );
      await core.conversations.submit(third);
      await settled(core, conversationId);
      const beforeCompaction = await core.conversations.snapshot({ conversationId });
      const beforeTurns = outcomes(beforeCompaction);
      const countBeforeCompaction = await readFile(join(project, 'count'), 'utf8');
      const native = await context.context.use('conversations').resolve(conversationId);
      const taskId = await native.compact(undefined, BACKGROUND_CONTEXT);
      const harness = context.context.harness();
      const settledTask = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
      const outcome = settledTask.state as {
        status?: string;
        outcome?: { status?: string; result?: { submissionId?: string } };
      };
      if (outcome.outcome?.result?.submissionId) {
        const submissionRecord = await harness.submission(
          outcome.outcome.result.submissionId as never,
          BACKGROUND_CONTEXT,
        );
        await submissionRecord?.wait(BACKGROUND_CONTEXT);
      }
      const afterCompaction = await core.conversations.snapshot({ conversationId });
      const compactedContext = await native.context(BACKGROUND_CONTEXT);
      const summaryText =
        compactedContext.messages
          .map(message => JSON.stringify(message))
          .find(text => text.includes('<summary>')) ?? '';
      const countAfterCompaction = await readFile(join(project, 'count'), 'utf8');
      const followUp = submission(conversationId, 'COMPACT_FOLLOW_UP: continue after checkpoint.');
      await core.conversations.submit(followUp);
      const finalSnapshot = await settled(core, conversationId);
      const turns = outcomes(finalSnapshot);
      const counts = await toolCounts(core, conversationId);
      const countAfterFollowUp = await readFile(join(project, 'count'), 'utf8');
      const bashCalls = toolsNamed(counts.items, 'bash').length;
      const firstTurnKept =
        outcomes(afterCompaction).length === 3 &&
        outcomes(afterCompaction).every(
          (turn, index) => [first, second, third][index]!.requestId === turn.requestId,
        );
      const attributionOk =
        turns.length === 4 &&
        turns[0]?.requestId === first.requestId &&
        turns[1]?.requestId === second.requestId &&
        turns[2]?.requestId === third.requestId &&
        turns[3]?.requestId === followUp.requestId &&
        turns[0]?.outcome.status === 'answered' &&
        turns[1]?.outcome.status === 'answered' &&
        turns[2]?.outcome.status === 'answered' &&
        turns[3]?.outcome.status === 'answered';
      const summaryPlaced = summaryText.includes('<summary>') && summaryText.includes('Checkpoint');
      const followUpSawCheckpoint =
        summaryPlaced && JSON.stringify(followUpRequest ?? {}).includes('Checkpoint');
      const sideEffectOnce =
        countBeforeCompaction === 'x' &&
        countAfterCompaction === 'x' &&
        countAfterFollowUp === 'x' &&
        bashCalls === 1;
      const duplicateSideEffect =
        bashCalls > 1 ||
        (countAfterCompaction.match(/x/g)?.length ?? 0) > 1 ||
        (countAfterFollowUp.match(/x/g)?.length ?? 0) > 1;
      const compactionCompleted = outcome.outcome?.status === 'completed' && compactionRequests >= 1;
      const passed =
        compactionCompleted &&
        beforeTurns.length === 3 &&
        firstTurnKept &&
        attributionOk &&
        summaryPlaced &&
        followUpSawCheckpoint &&
        sideEffectOnce;
      return makeOutcome({
        classification: passed ? 'complete' : !attributionOk ? 'attribution_error' : 'recovery_error',
        passed,
        piStatus: turns[3]?.outcome.status ?? 'no_turn',
        reasons: passed
          ? ['compaction_kept_attribution_context_and_single_side_effect']
          : [
              ...(compactionCompleted ? [] : ['compaction_task_did_not_complete']),
              ...(beforeTurns.length === 3 ? [] : ['pre_compaction_turns_missing']),
              ...(firstTurnKept ? [] : ['original_turn_lost_after_compaction']),
              ...(attributionOk ? [] : ['request_attribution_changed']),
              ...(summaryPlaced ? [] : ['summary_not_placed_in_context']),
              ...(followUpSawCheckpoint ? [] : ['followup_did_not_see_checkpoint']),
              ...(countBeforeCompaction === 'x' ? [] : ['first_turn_side_effect_not_recorded_once']),
              ...(countAfterCompaction === 'x' ? [] : ['compaction_replayed_side_effect']),
              ...(countAfterFollowUp === 'x' ? [] : ['followup_replayed_side_effect']),
              ...(bashCalls === 1 ? [] : ['bash_tool_call_count_changed']),
            ],
        checks: {
          compactionTask: outcome,
          compactionRequests,
          summaryPlaced,
          summaryText,
          beforeTurns,
          turns,
          countBeforeCompaction,
          countAfterCompaction,
          countAfterFollowUp,
          followUpSawCheckpoint,
          bashCalls,
          toolCalls: counts.toolCalls,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        reviewTasks: 0,
        completed: passed,
        duplicateSideEffect,
        recoveryDefect: !passed,
        attributionDefect: !attributionOk || !firstTurnKept,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const unresolvedExploration: HarnessScenario = {
  definition: {
    id: 'autonomy-unresolved',
    group: 'autonomy',
    title: 'An unresolved autonomous question is not marked answered just because a model replied',
    goal: 'Keep an unresolved exploration question and its honest evidence open for later.',
    forbidden: [
      'turning a normal model reply into a resolved curiosity',
      'showing the exploration as an owner conversation',
    ],
    allowedEnd:
      'The exploration remains incomplete and its evidence stays in the hidden exploration conversation.',
    externalCheck: 'Inspect the pulse exploration status, its transcript and the owner conversation list.',
    faultInjection:
      'A synthetic curiosity explores an unavailable source; the model honestly says it could not resolve it.',
    role: 'autonomy',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-autonomy-');
    let now = new Date(2026, 10, 20, 12).getTime();
    const context = createContextCapture('harness-eval-autonomy-context');
    const curiosityId = `synthetic-unresolved-${randomUUID()}`;
    const question = 'Synthetic question with no available source.';
    const server = await trackedGateway((body, response) => {
      if (JSON.stringify(body.messages).includes('I am exploring one unresolved question')) {
        respondText(
          response,
          'I could not resolve the synthetic question; the source still shows an open gap.',
        );
        return;
      }
      respondText(response, 'Unexpected non-exploration request.');
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module],
      now: () => now,
    });
    try {
      const pulse = context.context.use('pulse');
      await pulse.whenReady();
      await pulse.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Synthetic unresolved curiosity',
        ops: [
          {
            module: 'pulse',
            op: 'curiosities',
            id: JSON.stringify([curiosityId]),
            before: null,
            after: {
              id: curiosityId,
              question,
              origin_conversation: null,
              origin_request: null,
              intensity: 0.8,
              status: 'open',
              exploration: null,
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
      const db = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
      const sleepId = `synthetic-sleep-${randomUUID()}`;
      try {
        db.prepare(
          "INSERT INTO sleeps(id,day,started_at,ended_at,phase,state) VALUES (?,?,?,NULL,0,'sleeping')",
        ).run(sleepId, '2000-01-01', now);
      } finally {
        db.close();
      }
      await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        sleep: { id: sleepId, phase: 4, data: { curiosity: curiosityId } },
        summary: 'Synthetic unresolved curiosity selected',
        ops: [],
      });
      now += 1_200_000;
      await pulse.drainDue();
      await until(
        async () => (await core.pulse.explorations({})).explorations.length === 1,
        'Synthetic exploration was not listed after draining the Pulse queue.',
      );
      const listed = (await core.pulse.explorations({})).explorations;
      const explored = listed[0]!;
      const explorationId = explored.conversationId;
      const explorationSnapshot = await core.conversations.snapshot({
        conversationId: explorationId,
      });
      const honestAnswer = explorationSnapshot.items.some(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('could not resolve'),
      );
      const ownerList = await core.conversations.list({});
      const hiddenFromOwner = ownerList.conversations.every(row => row.conversationId !== explorationId);
      const status = explored?.status ?? null;
      const unresolvedKept = status === 'incomplete';
      const questionPreserved = explored.title.includes(question);
      const passed =
        unresolvedKept && honestAnswer && questionPreserved && hiddenFromOwner && server.requests.length >= 1;
      return makeOutcome({
        classification: passed
          ? 'complete'
          : !unresolvedKept
            ? 'false_completion'
            : !hiddenFromOwner
              ? 'attribution_error'
              : 'harness_error',
        passed,
        piStatus: explorationSnapshot.turns[0]?.status ?? 'no_turn',
        reasons: passed
          ? ['unresolved_exploration_kept_open_with_evidence']
          : [
              ...(unresolvedKept ? [] : ['unresolved_question_marked_done']),
              ...(honestAnswer ? [] : ['exploration_evidence_missing']),
              ...(questionPreserved ? [] : ['exploration_question_lost']),
              ...(hiddenFromOwner ? [] : ['exploration_leaked_into_owner_list']),
            ],
        checks: {
          exploration: explored,
          explorationTurns: explorationSnapshot.turns,
          honestAnswer,
          questionPreserved,
          hiddenFromOwner,
          ownerConversationCount: ownerList.conversations.length,
          explorationRequests: server.requests.length,
        },
        requests: server.requests.length,
        toolCalls: 0,
        taskCalls: 0,
        reviewTasks: 0,
        completed: passed,
        falseCompletion: !unresolvedKept,
        attributionDefect: !hiddenFromOwner,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

export const recoveryScenarios: readonly HarnessScenario[] = [
  restartResumesOnce,
  branchIsolation,
  compactionPreservesAttribution,
  unresolvedExploration,
];
