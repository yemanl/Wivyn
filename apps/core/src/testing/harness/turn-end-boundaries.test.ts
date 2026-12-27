import assert from 'node:assert/strict';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import {
  GenerationTask,
  type RunEnd,
  type TaskId,
} from '@earendil-works/pi-durable';
import {
  BACKGROUND_CONTEXT,
  Type,
  defineModule,
  defineTool,
  hook,
  type ModuleFactory,
} from '../../runtime/module.js';
import { chunk, settled, until } from '../core.js';
import { outcomes } from '../outcomes.js';
import { createContextCapture, createReviewGate } from './controls.js';
import {
  allItems,
  beginScenarioScope,
  disposeScenarioScope,
  lastUserText,
  respondLength,
  respondText,
  respondTools,
  runInScenarioScope,
  scenarioCore,
  scenarioRoot,
  submission,
  toolTextsAfterLastUser,
  trackedGateway,
} from './support.js';

async function withScenario<T>(task: () => Promise<T>): Promise<T> {
  const scope = beginScenarioScope();
  try {
    return await runInScenarioScope(scope, task);
  } finally {
    await disposeScenarioScope(scope);
  }
}

async function inspectTask(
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

function createResponseObserver() {
  const responses: AssistantMessage[] = [];
  const module: ModuleFactory = defineModule(() => ({
    name: 'harness-boundary-response-observer',
    hooks: [
      hook(GenerationTask, {
        afterResponse(message) {
          responses.push(message);
        },
      }),
    ],
  }));
  return { module, responses };
}

function createRunEndObserver() {
  const ends: RunEnd[] = [];
  const module: ModuleFactory = defineModule(() => ({
    name: 'harness-boundary-run-end-observer',
    hooks: [
      hook(GenerationTask, {
        onRunEnd(end) {
          ends.push(end);
        },
      }),
    ],
  }));
  return { module, ends };
}

function createProbeTool() {
  const calls: string[] = [];
  const tool = defineTool({
    name: 'probe_step',
    description: 'Synthetic no-op probe used only in boundary regression tests.',
    parameters: Type.Object({ step: Type.String({ minLength: 1 }) }),
    async execute({ step }) {
      calls.push(step);
      return {
        output: [{ type: 'text', text: JSON.stringify({ step, ok: true }) }],
      };
    },
  });
  const module: ModuleFactory = defineModule(() => ({
    name: 'harness-boundary-probe-tool',
    tools: [tool],
  }));
  return { module, calls };
}

function respondTruncatedToolCall(
  response: import('node:http').ServerResponse,
  call: { id: string; name: string; rawArguments: string },
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.rawArguments },
        },
      ],
    }) +
      chunk({}, 'length') +
      'data: [DONE]\n\n',
  );
}

test(
  'boundary 1: stopReason length must not settle as answered and distinguishes text truncation from incomplete tool calls',
  async () => {
    await withScenario(async () => {
      // Subcase 1a: plain text truncated with finish_reason 'length'
      const textRoot = await scenarioRoot('wivyn-boundary-length-text-');
      const textContext = createContextCapture();
      const textObserver = createResponseObserver();
      const textServer = await trackedGateway((_body, response) => {
        respondLength(response, 'Step 1: inspect the entry point.');
      });
      const textCore = await scenarioCore(textRoot, {
        env: textServer.env(),
        extra: [textContext.module, textObserver.module],
      });
      const textConv = await textCore.root();
      const textReq = submission(textConv, 'Give me a plan with Step 1, Step 2, and Step 3.');
      await textCore.conversations.submit(textReq);
      const textSnapshot = await settled(textCore, textConv);
      const textOutcome = outcomes(textSnapshot)[0]?.outcome;
      const textResult = await textContext.context
        .use('conversations')
        .requestResult(textConv, textReq.requestId);

      assert.equal(textObserver.responses[0]?.stopReason, 'length');
      assert.equal(
        textObserver.responses[0]?.content.some(block => block.type === 'toolCall'),
        false,
        'text truncation should have no toolCall block',
      );
      assert.notEqual(
        textOutcome?.status,
        'answered',
        'length-truncated text turn must not be reported as answered',
      );
      assert.equal(textOutcome?.status, 'failed');
      assert.equal(textResult.status, 'failed');
      assert.equal(textResult.truncation, 'text');
      assert.equal(textResult.reply, 'Step 1: inspect the entry point.');
      assert.ok(
        textSnapshot.items.some(
          item => item.type === 'partial' && !item.live && item.text.includes('Step 1: inspect the entry point.'),
        ),
        'truncated text must remain visible in the transcript',
      );
      assert.equal(
        textSnapshot.items.some(item => item.type === 'tool'),
        false,
        'plain text truncation should not produce tool items',
      );

      // Subcase 1b: incomplete tool call truncated with finish_reason 'length'
      const toolRoot = await scenarioRoot('wivyn-boundary-length-tool-');
      const project = join(toolRoot, 'project');
      await mkdir(project, { recursive: true });
      const toolContext = createContextCapture();
      const toolObserver = createResponseObserver();
      const toolServer = await trackedGateway((_body, response) => {
        respondTruncatedToolCall(response, {
          id: 'call_truncated_write',
          name: 'write',
          rawArguments: '{"path":"truncated.txt","content":"incomplete',
        });
      });
      const toolCore = await scenarioCore(toolRoot, {
        env: toolServer.env(),
        extra: [toolContext.module, toolObserver.module],
      });
      const toolConv = await toolCore.root();
      await toolCore.conversations.update({ action: 'project', conversationId: toolConv, cwd: project });
      const toolReq = submission(toolConv, 'Write truncated.txt.');
      await toolCore.conversations.submit(toolReq);
      const toolSnapshot = await settled(toolCore, toolConv);
      const toolOutcome = outcomes(toolSnapshot)[0]?.outcome;
      const toolResult = await toolContext.context
        .use('conversations')
        .requestResult(toolConv, toolReq.requestId);
      const wroteFile = await access(join(project, 'truncated.txt')).then(
        () => true,
        () => false,
      );

      assert.equal(toolObserver.responses[0]?.stopReason, 'length');
      assert.equal(
        toolObserver.responses[0]?.content.some(block => block.type === 'toolCall'),
        true,
        'incomplete tool call truncation must be distinguishable from plain text truncation',
      );
      assert.equal(wroteFile, false, 'incomplete truncated tool call must not execute');
      assert.notEqual(
        toolOutcome?.status,
        'answered',
        'incomplete tool call truncated by length must not be reported as answered',
      );
      assert.equal(toolOutcome?.status, 'failed');
      assert.equal(toolResult.status, 'failed');
      assert.equal(toolResult.truncation, 'tool_call');
      assert.equal(toolResult.toolResults.length, 0);
      const truncatedToolItem = toolSnapshot.items.find(
        item => item.type === 'tool' && item.callId === 'call_truncated_write',
      );
      assert.ok(truncatedToolItem && truncatedToolItem.type === 'tool');
      assert.equal(truncatedToolItem.status, 'error', 'incomplete tool call must not stay pending');
    });
  },
);

test('boundary 2: onYield continue suppresses internal pi.user from owner transcript, preserves delegation requestId, and splits candidate/final answers', async () => {
  await withScenario(async () => {
    const root = await scenarioRoot('wivyn-boundary-continue-');
    const context = createContextCapture();
    const continuation = 'Continue the task and include option C.';
    const gate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'continue', mode: 'wait' } : undefined,
    );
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
    const conversationId = await core.root();
    const request = submission(conversationId, 'Compare option A, option B, and option C.');
    await core.conversations.submit(request);
    const handle = await gate.waitFor();
    await gate.decide(handle, { kind: 'continue', text: continuation });

    const snapshot = await settled(core, conversationId);
    const outcome = outcomes(snapshot)[0]?.outcome;
    assert.equal(outcome?.status, 'answered');
    assert.equal(server.requests.length, 2);
    assert.ok(
      JSON.stringify(server.requests[1]?.messages).includes(continuation),
      'continuation text must reach the second provider request',
    );

    // Pi still appends a `pi.user` entry for the internal onYield continuation, and the review task writes `wivyn.feedback`.
    const native = await context.context.use('conversations').resolve(conversationId);
    const page = await native.entries({}, 50, undefined, BACKGROUND_CONTEXT);
    const piUserEntries = page.items.filter(entry => entry.kind === 'pi.user');
    assert.equal(piUserEntries.length, 2, 'Pi appends a second pi.user entry for the continuation');

    const items = await allItems(core, conversationId);
    const ownerMessages = items.filter(
      (item): item is Extract<typeof item, { type: 'message' }> =>
        item.type === 'message' && item.role === 'owner',
    );
    const wivynMessages = items.filter(
      (item): item is Extract<typeof item, { type: 'message' }> =>
        item.type === 'message' && item.role === 'wivyn',
    );
    const candidateItem = wivynMessages.find(item => item.text.includes('Option A and option B'));
    const finalItem = wivynMessages.find(item => item.text.includes('Final comparison'));
    const internalProjectedAsOwner = ownerMessages.find(item => item.text === continuation);

    assert.equal(
      internalProjectedAsOwner,
      undefined,
      'internal onYield continuation must be suppressed from owner transcript items',
    );
    assert.equal(ownerMessages.length, 1, 'transcript must show only the real owner input');
    assert.equal(candidateItem?.requestId, request.requestId);
    assert.equal(candidateItem?.answer, 'candidate', 'superseded candidate answer must carry answer: candidate');
    assert.ok(finalItem, 'final continued answer should be present in transcript');
    assert.equal(
      finalItem.requestId,
      request.requestId,
      'follow-up answer after onYield continue must keep the original requestId',
    );
    assert.equal(finalItem.answer, 'final', 'settled final answer must carry answer: final');

    // Final-only delivery: requestResult returns only the final answer, never the superseded candidate.
    const result = await context.context
      .use('conversations')
      .requestResult(conversationId, request.requestId);
    assert.equal(result.status, 'answered');
    assert.equal(
      result.reply,
      'Final comparison: option A, option B, and option C are documented.',
    );

    // Durable wivyn.feedback attribution records executed status with exact continuationEntryId.
    const feedbacks = await context.context.use('conversations').feedbackRecords(conversationId);
    assert.equal(feedbacks.length, 1);
    assert.equal(feedbacks[0]!.data.decision, 'continue');
    assert.equal(feedbacks[0]!.data.delegationRequestId, request.requestId);
    assert.deepEqual(feedbacks[0]!.data.runRequestIds, [request.requestId]);
    assert.equal(feedbacks[0]!.status, 'executed');
    assert.ok(feedbacks[0]!.continuationEntryId !== undefined);
  });
});

test('boundary 3: queued steer or reset during review abandons automatic continuation without acting before new instruction', async () => {
  await withScenario(async () => {
    // Subcase 3a: steer queued during review
    {
      const root = await scenarioRoot('wivyn-boundary-steer-review-');
      const context = createContextCapture();
      const gate = createReviewGate(({ index }) =>
        index === 0 ? { label: 'steer', mode: 'wait' } : undefined,
      );
      const continuation = 'OLD_CONTINUATION_TEXT';
      const server = await trackedGateway((body, response, index) => {
        if (index === 0) {
          respondText(response, 'The old comparison is ready.');
          return;
        }
        const latest = lastUserText(body);
        respondText(
          response,
          latest.includes('Answer only whether Hotel B is fastest')
            ? 'Understood: Hotel B is the fastest option.'
            : `Unexpected continuation: ${latest}`,
        );
      });
      const core = await scenarioCore(root, {
        env: server.env(),
        extra: [context.module, gate.module],
      });
      const conversationId = await core.root();
      const original = submission(conversationId, 'Compare Hotel A and Hotel B.');
      await core.conversations.submit(original);
      const handle = await gate.waitFor();

      const steer = submission(
        conversationId,
        'Stop comparing. Answer only whether Hotel B is fastest.',
        'steer',
      );
      await core.conversations.submit(steer);
      await gate.decide(handle, { kind: 'continue', text: continuation });

      const snapshot = await settled(core, conversationId);
      const byRequest = new Map(outcomes(snapshot).map(item => [item.requestId, item.outcome]));

      // Abandoned continuation never executes or enters pi.user history.
      assert.equal(server.requests.length, 2);
      assert.equal(
        server.requests.some(request => JSON.stringify(request.messages).includes(continuation)),
        false,
        'abandoned continuation must never reach a provider request',
      );
      assert.ok(
        lastUserText(server.requests[1]!).includes('Answer only whether Hotel B is fastest'),
        'queued steer must act immediately as the second model request',
      );
      assert.equal(byRequest.get(original.requestId)?.status, 'answered');
      assert.equal(byRequest.get(steer.requestId)?.status, 'answered');

      // Verify leftover continuation decision is recorded on the durable review task, not as pi.user.
      const reviewState = await inspectTask(context.context, handle.taskId);
      assert.deepEqual(reviewState, {
        status: 'terminal',
        outcome: { status: 'completed', result: { continue: continuation } },
      });
      const native = await context.context.use('conversations').resolve(conversationId);
      const page = await native.entries({}, 50, undefined, BACKGROUND_CONTEXT);
      assert.equal(
        page.items.some(
          entry => entry.kind === 'pi.user' && JSON.stringify(entry.model ?? []).includes(continuation),
        ),
        false,
        'abandoned continuation must not be appended as a pi.user entry',
      );
    }

    // Subcase 3b: reset queued during review
    {
      const root = await scenarioRoot('wivyn-boundary-reset-review-');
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
      const conversationId = await core.root();
      const oldRequest = submission(conversationId, 'Old context request.');
      await core.conversations.submit(oldRequest);
      const handle = await gate.waitFor();

      const native = await context.context.use('conversations').resolve(conversationId);
      await native.reset('Fresh reset handoff.', BACKGROUND_CONTEXT);
      await gate.decide(handle, { kind: 'continue', text: continuation });
      await settled(core, conversationId);

      // Before any new user message, the abandoned continuation did not fire any extra model call.
      assert.equal(server.requests.length, 1);
      const reviewState = await inspectTask(context.context, handle.taskId);
      assert.deepEqual(reviewState, {
        status: 'terminal',
        outcome: { status: 'completed', result: { continue: continuation } },
      });

      const fresh = submission(conversationId, 'New question after reset.');
      await core.conversations.submit(fresh);
      const afterFresh = await settled(core, conversationId);
      const freshOutcome = outcomes(afterFresh).find(item => item.requestId === fresh.requestId)?.outcome;

      assert.equal(server.requests.length, 2);
      const freshPrompt = JSON.stringify(server.requests[1]?.messages ?? []);
      assert.equal(
        server.requests.some(request => JSON.stringify(request.messages).includes(continuation)),
        false,
        'abandoned continuation must never execute after reset',
      );
      assert.ok(freshPrompt.includes('Fresh reset handoff.'));
      assert.ok(freshPrompt.includes('New question after reset.'));
      assert.equal(freshPrompt.includes('Old context request.'), false);
      assert.equal(freshPrompt.includes('Old context candidate answer.'), false);
      assert.equal(freshOutcome?.status, 'answered');
    }
  });
});

test('boundary 4: abort during review emits cut aborted (not review passed) and continuation resets tool-round counter', async () => {
  await withScenario(async () => {
    // Subcase 4a: abort during waiting onYield review
    {
      const root = await scenarioRoot('wivyn-boundary-abort-review-');
      const context = createContextCapture();
      const runEnds = createRunEndObserver();
      const gate = createReviewGate(({ index }) =>
        index === 0 ? { label: 'cancel', mode: 'wait' } : undefined,
      );
      const server = await trackedGateway((_body, response) => {
        respondText(response, 'Unverified candidate answer.');
      });
      const core = await scenarioCore(root, {
        env: server.env(),
        extra: [context.module, runEnds.module, gate.module],
      });
      const conversationId = await core.root();
      const request = submission(conversationId, 'Produce an answer that needs review.');
      await core.conversations.submit(request);
      const handle = await gate.waitFor();

      const cancelled = await core.conversations.cancel({
        conversationId,
        requestId: request.requestId,
      });
      const snapshot = await settled(core, conversationId);
      await until(() => runEnds.ends.length >= 1, 'Expected onRunEnd event after abort during review.');

      const reviewState = await inspectTask(context.context, handle.taskId);
      assert.deepEqual(
        reviewState,
        {
          status: 'terminal',
          outcome: { status: 'aborted', reason: 'review_cancelled' },
        },
        'waiting review task must terminate as aborted, not passed',
      );

      const end = runEnds.ends[0]!;
      assert.equal(end.kind, 'answered');
      assert.equal(
        end.cut,
        'aborted',
        'onRunEnd must carry cut: aborted when aborted during review',
      );

      // Known gap on Pi 1.12.0 / current Core: Pi settles the original input `done` when aborted
      // during `yield`, so Core's public turn ledger currently projects `answered` even though
      // `onRunEnd` carried `cut: 'aborted'` and the review task was aborted. Callers must not treat
      // this settlement as review passed.
      const publicOutcome = outcomes(snapshot)[0]?.outcome;
      assert.equal(
        cancelled.outcome.status,
        'answered',
        'known gap: cancel during review currently sees Pi input settled done (answered)',
      );
      assert.equal(
        publicOutcome?.status,
        'answered',
        'known gap: public turn outcome currently reflects Pi done despite cut: aborted',
      );
    }

    // Subcase 4b: automatic continuation resets Pi's tool-round counter (`live.run.turns`)
    {
      const root = await scenarioRoot('wivyn-boundary-turns-reset-');
      const context = createContextCapture();
      const runEnds = createRunEndObserver();
      const probe = createProbeTool();
      const gate = createReviewGate(({ index }) =>
        index === 0
          ? {
              label: 'reset-turns',
              mode: 'continue',
              continuation: 'Run one more verification probe.',
            }
          : undefined,
      );
      const server = await trackedGateway((body, response, index) => {
        const latestUser = lastUserText(body);
        const toolsThisTurn = toolTextsAfterLastUser(body).length;
        // Turn 1 (requests 0..3): 1 tool round -> candidate answer -> onYield continue (resets turns to 0)
        // -> 2nd tool round -> final answer. With maxTurns=2 this only finishes because continuation resets turns.
        if (latestUser.includes('Run with continuation')) {
          if (toolsThisTurn === 0) {
            respondTools(response, {
              id: 'probe_1',
              name: 'probe_step',
              arguments: { step: 'before-continue' },
            });
            return;
          }
          respondText(response, 'Candidate after first probe.');
          return;
        }
        if (latestUser.includes('Run one more verification probe.')) {
          if (toolsThisTurn === 0) {
            respondTools(response, {
              id: 'probe_2',
              name: 'probe_step',
              arguments: { step: 'after-continue' },
            });
            return;
          }
          respondText(response, 'Final answer after second probe.');
          return;
        }
        // Turn 2 (control, no onYield continuation): 2 consecutive tool rounds hit maxTurns=2 -> turn_limit.
        respondTools(response, {
          id: `control_probe_${index}`,
          name: 'probe_step',
          arguments: { step: `control-${toolsThisTurn + 1}` },
        });
      });
      const core = await scenarioCore(root, {
        env: server.env(),
        extra: [context.module, runEnds.module, probe.module, gate.module],
      });
      const conversationId = await core.root();
      const native = await context.context.use('conversations').resolve(conversationId);
      await native.configure({ maxTurns: 2 }, BACKGROUND_CONTEXT);

      // Turn 1: succeeds across 2 tool rounds + 2 answers (4 requests) because onYield resets turns to 0.
      const continuedReq = submission(conversationId, 'Run with continuation.');
      await core.conversations.submit(continuedReq);
      const snap1 = await settled(core, conversationId);
      await until(() => runEnds.ends.length >= 1, 'Expected onRunEnd for continued turn.');

      assert.equal(outcomes(snap1)[0]?.outcome.status, 'answered');
      assert.equal(server.requests.length, 4);
      assert.deepEqual(probe.calls, ['before-continue', 'after-continue']);
      assert.equal(runEnds.ends[0]?.kind, 'answered');

      // Turn 2 (control): without onYield continuation, 2 tool rounds reach maxTurns=2 and end unanswered (turn_limit).
      const controlReq = submission(conversationId, 'Run control without continuation.');
      await core.conversations.submit(controlReq);
      const snap2 = await settled(core, conversationId);
      await until(() => runEnds.ends.length >= 2, 'Expected onRunEnd for control turn.');

      const controlOutcome = outcomes(snap2).find(item => item.requestId === controlReq.requestId)?.outcome;
      assert.equal(controlOutcome?.status, 'failed');
      assert.equal(
        server.requests.length,
        6,
        'control run must stop after 2 tool rounds without a 3rd generation request',
      );
      assert.deepEqual(probe.calls, ['before-continue', 'after-continue', 'control-1', 'control-2']);
      assert.equal(runEnds.ends[1]?.kind, 'unanswered');
      if (runEnds.ends[1]?.kind === 'unanswered') {
        assert.equal(runEnds.ends[1].reason, 'turn_limit');
      }
    }
  });
});
