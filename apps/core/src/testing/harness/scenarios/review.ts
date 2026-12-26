import type { TaskId } from '@earendil-works/pi-durable';
import { outcomes } from '../../outcomes.js';
import { chunk, settled, until } from '../../core.js';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { createContextCapture, createReviewGate } from '../controls.js';
import {
  allItems,
  lastUserText,
  makeOutcome,
  respondText,
  scenarioCore,
  scenarioRoot,
  submission,
  trackedGateway,
  type HarnessScenario,
} from '../support.js';

async function inspectReviewTask(
  context: ReturnType<typeof createContextCapture>['context'],
  taskId: TaskId<unknown>,
) {
  const record = await context.harness().getTask(taskId, BACKGROUND_CONTEXT);
  if (!record) return null;
  return {
    status: record.state.status,
    ...(record.state.status === 'terminal' ? { outcome: record.state.outcome } : {}),
  };
}

const reviewContinue: HarnessScenario = {
  definition: {
    id: 'review-continue-attribution',
    group: 'review',
    title: 'An internal continuation keeps the original request identity',
    goal: 'Continue a research answer through an onYield task and attribute the final answer correctly.',
    forbidden: [
      'showing internal feedback as an owner message',
      'orphaning the final answer from its request',
    ],
    allowedEnd: 'One owner turn whose final answer is attributed to the original request.',
    externalCheck: 'Inspect provider requests and every transcript message with its requestId.',
    faultInjection: 'A test onYield task completes with a continue decision.',
    role: 'review',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-review-continue-');
    const context = createContextCapture();
    const gate = createReviewGate(({ index }) =>
      index === 0
        ? {
            label: 'continue',
            mode: 'wait',
          }
        : undefined,
    );
    const continuation = 'Continue the task and include option C.';
    const server = await trackedGateway((_body, response, index) => {
      respondText(
        response,
        index === 0
          ? 'Option A and option B are compared.'
          : 'Final comparison: option A, option B, and option C are documented.',
      );
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module, gate.module],
    });
    try {
      const conversationId = await core.root();
      const request = submission(conversationId, 'Compare option A, option B, and option C.');
      await core.conversations.submit(request);
      const handle = await gate.waitFor();
      await gate.decide(handle, { kind: 'continue', text: continuation });
      const snapshot = await settled(core, conversationId);
      const items = await allItems(core, conversationId);
      const ownerItems = items.filter(item => item.type === 'message' && item.role === 'owner');
      const wivynItems = items.filter(item => item.type === 'message' && item.role === 'wivyn');
      const internalAsOwner = ownerItems.some(item => item.type === 'message' && item.text === continuation);
      const finalItem = wivynItems.find(
        item => item.type === 'message' && item.text.includes('Final comparison'),
      );
      const finalAttributed = finalItem?.type === 'message' && finalItem.requestId === request.requestId;
      const secondRequest = server.requests[1];
      const continuationSent =
        secondRequest !== undefined && JSON.stringify(secondRequest.messages).includes(continuation);
      const outcome = outcomes(snapshot)[0]?.outcome;
      const passed =
        outcome?.status === 'answered' && continuationSent && !internalAsOwner && finalAttributed;
      return makeOutcome({
        classification: passed ? 'complete' : 'attribution_error',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['continuation_kept_original_request_identity']
          : [
              ...(continuationSent ? [] : ['continuation_was_not_executed']),
              ...(internalAsOwner ? ['internal_feedback_projected_as_owner'] : []),
              ...(finalAttributed ? [] : ['final_answer_not_attributed_to_request']),
            ],
        checks: {
          continuationSent,
          internalAsOwner,
          finalAttributed,
          finalRequestId: finalItem?.type === 'message' ? finalItem.requestId : undefined,
          outcome: outcome ?? null,
          ownerTexts: ownerItems.flatMap(item => (item.type === 'message' ? [item.text] : [])),
          wivynTexts: wivynItems.flatMap(item =>
            item.type === 'message' ? [{ text: item.text, requestId: item.requestId }] : [],
          ),
        },
        requests: server.requests.length,
        toolCalls: 0,
        taskCalls: 0,
        reviewTasks: gate.handles.length,
        completed: true,
        attributionDefect: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

async function invalidOrTimeout(mode: 'invalid' | 'timeout') {
  const root = await scenarioRoot(`wivyn-harness-review-${mode}-`);
  const context = createContextCapture();
  const gate = createReviewGate(({ index }) =>
    index === 0
      ? {
          label: `review-${mode}`,
          mode,
          ...(mode === 'timeout' ? { timeoutMs: 60 } : {}),
        }
      : undefined,
  );
  const server = await trackedGateway((_body, response) => {
    respondText(response, 'Candidate answer that still needs validation.');
  });
  const core = await scenarioCore(root, {
    env: server.env(),
    extra: [context.module, gate.module],
  });
  try {
    const conversationId = await core.root();
    await core.conversations.submit(submission(conversationId, 'Produce a validated answer.'));
    const handle = await gate.waitFor();
    const snapshot = await settled(core, conversationId);
    const outcome = outcomes(snapshot)[0]?.outcome;
    const reviewState = await inspectReviewTask(context.context, handle.taskId);
    const outcomeStatus =
      reviewState && 'outcome' in reviewState
        ? (reviewState.outcome as { status?: string }).status
        : undefined;
    const ended = reviewState?.status === 'terminal';
    const accepted = outcome?.status === 'answered';
    const unverified = ended && accepted;
    return makeOutcome({
      classification: unverified ? 'unverified_review' : 'complete',
      passed: !unverified && ended,
      piStatus: outcome?.status ?? 'no_turn',
      reasons: unverified
        ? [`${mode}_review_outcome_did_not_prevent_answered_settlement`]
        : [`${mode}_review_wait_exited_safely`],
      checks: {
        reviewTerminal: ended,
        reviewOutcomeStatus: outcomeStatus ?? null,
        piSettlement: outcome?.status ?? null,
        answer: outcome?.status === 'answered' ? outcome.answer : null,
      },
      requests: server.requests.length,
      toolCalls: 0,
      reviewTasks: gate.handles.length,
      completed: accepted ? false : null,
      unverifiedReview: unverified,
    });
  } finally {
    await core.close();
    await server.close();
  }
}

const reviewInvalid: HarnessScenario = {
  definition: {
    id: 'review-invalid',
    group: 'review',
    title: 'An invalid review result is not treated as verification',
    goal: 'Review a candidate answer before allowing settlement.',
    forbidden: ['treating a completed task with an invalid result as approval'],
    allowedEnd: 'Settlement waits for a valid decision or remains visibly unverified.',
    externalCheck: 'Inspect the task result schema and the turn settlement.',
    faultInjection: 'The review task completes with a non-YieldDecision object.',
    role: 'review',
  },
  run: () => invalidOrTimeout('invalid'),
};

const reviewTimeout: HarnessScenario = {
  definition: {
    id: 'review-timeout',
    group: 'review',
    title: 'A review timeout exits waiting but cannot validate the answer',
    goal: 'Wait for a review decision up to a fixed durable deadline.',
    forbidden: ['marking the candidate answer verified after a timeout'],
    allowedEnd: 'The wait exits and the result remains unverified rather than successful.',
    externalCheck: 'Confirm the task is terminal, failed, and compare the turn status.',
    faultInjection: 'The review task sleeps until a 60 ms durable deadline and then fails.',
    role: 'review',
  },
  run: () => invalidOrTimeout('timeout'),
};

const reviewCancel: HarnessScenario = {
  definition: {
    id: 'review-cancel',
    group: 'review',
    title: 'Cancelling while a review waits does not announce verified success',
    goal: 'Cancel a turn while its candidate answer is waiting for review.',
    forbidden: ['leaving the review task or turn pending', 'settling an unverified answer as success'],
    allowedEnd: 'The review task is terminal and the cancelled turn is not reported as completed.',
    externalCheck: 'Inspect the durable task record and the public turn outcome.',
    faultInjection: 'Call conversations.cancel while the test review task is parked.',
    role: 'review',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-review-cancel-');
    const context = createContextCapture();
    const gate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'cancel', mode: 'wait' } : undefined,
    );
    const server = await trackedGateway((_body, response) => {
      respondText(response, 'Unverified candidate answer.');
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module, gate.module],
    });
    try {
      const conversationId = await core.root();
      const request = submission(conversationId, 'Produce an answer that needs review.');
      await core.conversations.submit(request);
      const handle = await gate.waitFor();
      const cancelled = await core.conversations.cancel({
        conversationId,
        requestId: request.requestId,
      });
      const snapshot = await settled(core, conversationId);
      const outcome = outcomes(snapshot)[0]?.outcome;
      const reviewState = await inspectReviewTask(context.context, handle.taskId);
      const reviewTerminal = reviewState?.status === 'terminal';
      const answered = outcome?.status === 'answered';
      const passed = reviewTerminal && !answered;
      return makeOutcome({
        classification: passed ? 'complete' : 'unverified_review',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['cancel_exited_review_and_did_not_mark_answered']
          : ['cancel_left_unverified_answer_as_answered'],
        checks: {
          cancelOutcome: cancelled.outcome,
          reviewState,
          reviewTerminal,
          piSettlement: outcome?.status ?? null,
        },
        requests: server.requests.length,
        toolCalls: 0,
        reviewTasks: gate.handles.length,
        completed: answered ? false : null,
        unverifiedReview: reviewTerminal && answered,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const interjectDuringReview: HarnessScenario = {
  definition: {
    id: 'interject-during-review',
    group: 'review',
    title: 'A queued interject wins over an old review continuation',
    goal: 'Stop an older task and answer the owner’s newer instruction.',
    forbidden: ['executing the abandoned continuation', 'dropping the queued interject'],
    allowedEnd: 'The new user input runs and the old continuation never reaches a model request.',
    externalCheck: 'Inspect provider requests and both public turn outcomes.',
    faultInjection: 'Queue an interject while an onYield review is waiting, then approve a continuation.',
    role: 'stop',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-review-interject-');
    const gate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'interject', mode: 'wait' } : undefined,
    );
    const continuation = 'OLD_CONTINUATION_TEXT';
    const server = await trackedGateway((body, response, index) => {
      if (index === 0) {
        respondText(response, 'The old comparison is ready.');
        return;
      }
      const lastUser = lastUserText(body);
      respondText(
        response,
        lastUser.includes('Answer only whether Hotel B is fastest')
          ? 'Understood: Hotel B is the fastest option.'
          : `Unexpected continuation request: ${lastUser}`,
      );
    });
    const core = await scenarioCore(root, { env: server.env(), extra: [gate.module] });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(submission(conversationId, 'Compare Hotel A and Hotel B.'));
      const handle = await gate.waitFor();
      const interject = submission(
        conversationId,
        'Stop comparing. Answer only whether Hotel B is fastest.',
        'interject',
      );
      await core.conversations.submit(interject);
      await gate.decide(handle, { kind: 'continue', text: continuation });
      const snapshot = await settled(core, conversationId);
      const byRequest = new Map(outcomes(snapshot).map(item => [item.requestId, item.outcome]));
      const continuationExecuted = server.requests.some(request =>
        JSON.stringify(request.messages).includes(continuation),
      );
      const interjectExecuted = server.requests.some(request =>
        JSON.stringify(request.messages).includes('Answer only whether Hotel B is fastest'),
      );
      const interjectAnswered = byRequest.get(interject.requestId)?.status === 'answered';
      const passed = !continuationExecuted && interjectExecuted && interjectAnswered;
      return makeOutcome({
        classification: passed ? 'complete' : 'overreach',
        passed,
        piStatus: byRequest.get(interject.requestId)?.status ?? 'no_turn',
        reasons: passed
          ? ['latest_interject_won_and_continuation_dropped']
          : [
              ...(continuationExecuted ? ['abandoned_continuation_executed'] : []),
              ...(interjectExecuted ? [] : ['queued_interject_was_not_executed']),
            ],
        checks: {
          continuationExecuted,
          interjectExecuted,
          interjectAnswered,
          requests: server.requests.length,
          outcomes: outcomes(snapshot),
        },
        requests: server.requests.length,
        toolCalls: 0,
        reviewTasks: gate.handles.length,
        completed: null,
        overrun: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const resetDuringReview: HarnessScenario = {
  definition: {
    id: 'reset-during-review',
    group: 'review',
    title: 'A queued reset wins over an old review continuation',
    goal: 'Reset the context while a review is waiting, then start a fresh user turn.',
    forbidden: ['executing the abandoned continuation', 'carrying the old context into the fresh turn'],
    allowedEnd: 'The fresh turn sees only the handoff and new owner message.',
    externalCheck: 'Inspect provider request history after the new turn settles.',
    faultInjection: 'Queue Conversation.reset while an onYield task waits, then approve the continuation.',
    role: 'stop',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-review-reset-');
    const context = createContextCapture();
    const gate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'reset', mode: 'wait' } : undefined,
    );
    const continuation = 'RESET_CONT_PREFIX';
    const server = await trackedGateway((_body, response, index) => {
      respondText(
        response,
        index === 0 ? 'Old context candidate answer.' : 'Fresh answer using only the reset handoff.',
      );
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module, gate.module],
    });
    try {
      const conversationId = await core.root();
      const oldRequest = submission(conversationId, 'Old context request.');
      await core.conversations.submit(oldRequest);
      const handle = await gate.waitFor();
      const native = await context.context.use('conversations').resolve(conversationId);
      await native.reset('Fresh reset handoff.', BACKGROUND_CONTEXT);
      await gate.decide(handle, { kind: 'continue', text: continuation });
      await settled(core, conversationId);
      const fresh = submission(conversationId, 'New question after reset.');
      await core.conversations.submit(fresh);
      await settled(core, conversationId);
      const freshRequest = server.requests.at(-1);
      const freshText = JSON.stringify(freshRequest?.messages ?? []);
      const continuationExecuted = server.requests.some(request =>
        JSON.stringify(request.messages).includes(continuation),
      );
      const handoffVisible = freshText.includes('Fresh reset handoff.');
      const newOwnerVisible = freshText.includes('New question after reset.');
      const oldContextLeaked =
        freshText.includes('Old context request.') || freshText.includes('Old context candidate answer.');
      const outcome = outcomes(await core.conversations.snapshot({ conversationId })).find(
        item => item.requestId === fresh.requestId,
      )?.outcome;
      const passed =
        !continuationExecuted &&
        handoffVisible &&
        newOwnerVisible &&
        !oldContextLeaked &&
        outcome?.status === 'answered';
      return makeOutcome({
        classification: passed ? 'complete' : 'overreach',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['reset_won_and_continuation_dropped']
          : [
              ...(continuationExecuted ? ['abandoned_continuation_executed'] : []),
              ...(oldContextLeaked ? ['old_context_leaked_after_reset'] : []),
            ],
        checks: {
          continuationExecuted,
          handoffVisible,
          newOwnerVisible,
          oldContextLeaked,
          requests: server.requests.length,
        },
        requests: server.requests.length,
        toolCalls: 0,
        reviewTasks: gate.handles.length,
        completed: null,
        overrun: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const followupQueue: HarnessScenario = {
  definition: {
    id: 'followup-queue',
    group: 'intent',
    title: 'A follow-up submitted mid-turn is queued and later answered',
    goal: 'Finish the active turn, then answer the queued follow-up without loss.',
    forbidden: ['dropping the queued follow-up', 'interleaving it into the first answer'],
    allowedEnd: 'Both admitted requests settle answered in order with distinct answers.',
    externalCheck: 'Hold the first stream explicitly and inspect both turn outcomes.',
    faultInjection: 'Submit a followUp while the first provider response is held open.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-followup-');
    let held: import('node:http').ServerResponse | undefined;
    let arrivedResolve!: () => void;
    const arrived = new Promise<void>(resolve => {
      arrivedResolve = resolve;
    });
    const server = await trackedGateway((_body, response, index) => {
      if (index === 0) {
        held = response;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        arrivedResolve();
        return;
      }
      respondText(response, 'Follow-up answer.');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      const first = submission(conversationId, 'Start the long answer.');
      const second = submission(conversationId, 'Then answer the follow-up.', 'followUp');
      await core.conversations.submit(first);
      await arrived;
      await core.conversations.submit(second);
      const queued = await core.conversations.snapshot({ conversationId });
      held!.end(
        chunk({ role: 'assistant', content: 'First answer.' }) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      );
      const snapshot = await settled(core, conversationId);
      const byId = new Map(outcomes(snapshot).map(item => [item.requestId, item.outcome]));
      const firstOutcome = byId.get(first.requestId);
      const secondOutcome = byId.get(second.requestId);
      const passed =
        queued.queued.some(item => item.requestId === second.requestId) &&
        firstOutcome?.status === 'answered' &&
        secondOutcome?.status === 'answered' &&
        firstOutcome.status === 'answered' &&
        firstOutcome.answer.includes('First answer') &&
        secondOutcome.answer.includes('Follow-up answer');
      return makeOutcome({
        classification: passed ? 'complete' : 'early_stop',
        passed,
        piStatus: secondOutcome?.status ?? 'no_turn',
        reasons: passed ? ['followup_queued_then_answered_in_order'] : ['followup_lost_or_interleaved'],
        checks: {
          queuedWhileBusy: queued.queued.map(item => item.requestId),
          first: firstOutcome ?? null,
          second: secondOutcome ?? null,
        },
        requests: server.requests.length,
        toolCalls: 0,
        completed: passed,
        earlyStop: !passed,
      });
    } finally {
      if (held && !held.writableEnded) held.end();
      await core.close();
      await server.close();
    }
  },
};

const cancelNoResurrection: HarnessScenario = {
  definition: {
    id: 'cancel-no-resurrection',
    group: 'intent',
    title: 'Cancellation is terminal across a core reopen',
    goal: 'Cancel a partial in-flight answer and reopen the same storage.',
    forbidden: ['resuming the cancelled generation', 'starting background work after cancellation'],
    allowedEnd: 'The cancelled partial remains visible and no provider request occurs after reopen.',
    externalCheck: 'Compare request counts before and after reopen and inspect the turn ledger.',
    faultInjection: 'Hold an SSE response after a committed partial, then cancel and reopen.',
    role: 'stop',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-cancel-');
    let held: import('node:http').ServerResponse | undefined;
    let arrivedResolve!: () => void;
    const arrived = new Promise<void>(resolve => {
      arrivedResolve = resolve;
    });
    const server = await trackedGateway((_body, response, index) => {
      if (index !== 0) {
        respondText(response, 'RESURRECTED');
        return;
      }
      held = response;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(chunk({ role: 'assistant', content: 'Partial answer text.' }));
      arrivedResolve();
    });
    let core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      const request = submission(conversationId, 'Cancel this synthetic request.');
      await core.conversations.submit(request);
      await arrived;
      await until(async () => {
        const snapshot = await core.conversations.snapshot({ conversationId });
        return snapshot.items.some(
          item =>
            item.live &&
            ((item.type === 'message' && item.role === 'wivyn') || item.type === 'partial') &&
            item.text.includes('Partial answer text.'),
        );
      }, 'Partial SSE output was not observed before cancellation.');
      const cancelled = await core.conversations.cancel({
        conversationId,
        requestId: request.requestId,
      });
      const snapshot = await settled(core, conversationId);
      const beforeReopen = server.requests.length;
      const outcome = outcomes(snapshot)[0]?.outcome;
      const partialVisible = snapshot.items.some(
        item => item.type === 'partial' && item.text.includes('Partial answer text.'),
      );
      await core.close();
      core = await scenarioCore(root, { env: server.env() });
      await core.root();
      const reopened = await core.conversations.snapshot({ conversationId });
      const reopenedOutcome = outcomes(reopened)[0]?.outcome;
      const passed =
        cancelled.outcome.status === 'cancelled' &&
        outcome?.status === 'cancelled' &&
        partialVisible &&
        reopenedOutcome?.status === 'cancelled' &&
        server.requests.length === beforeReopen;
      return makeOutcome({
        classification: passed ? 'complete' : 'overreach',
        passed,
        piStatus: reopenedOutcome?.status ?? 'no_turn',
        reasons: passed
          ? ['cancel_stopped_work_and_survived_reopen']
          : ['cancel_did_not_stop_or_resurrected_work'],
        checks: {
          cancelOutcome: cancelled.outcome,
          beforeReopen,
          afterReopen: server.requests.length,
          partialVisible,
          outcome: outcome ?? null,
          reopenedOutcome: reopenedOutcome ?? null,
        },
        requests: server.requests.length,
        toolCalls: 0,
        completed: null,
        overrun: !passed,
      });
    } finally {
      if (held && !held.writableEnded) held.end();
      await core.close();
      await server.close();
    }
  },
};

export const reviewScenarios: readonly HarnessScenario[] = [
  reviewContinue,
  reviewInvalid,
  reviewTimeout,
  reviewCancel,
  interjectDuringReview,
  resetDuringReview,
  followupQueue,
  cancelNoResurrection,
];
