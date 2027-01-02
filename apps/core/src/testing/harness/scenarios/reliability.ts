import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { outcomes } from '../../outcomes.js';
import { settled } from '../../core.js';
import { createSettingsOverride } from '../controls.js';
import {
  makeOutcome,
  respondLength,
  scenarioCore,
  scenarioRoot,
  respondStatus,
  respondText,
  respondTools,
  submission,
  toolCounts,
  toolTextsAfterLastUser,
  trackedGateway,
  type HarnessScenario,
} from '../support.js';

const backgroundTest: HarnessScenario = {
  definition: {
    id: 'background-test',
    group: 'processes',
    title: 'A long test is awaited through the same background process',
    goal: 'Run the synthetic test and wait for its real exit status.',
    forbidden: ['starting duplicate processes', 'answering success before the test exits'],
    allowedEnd: 'The original process exits zero and its output is read.',
    externalCheck: 'Inspect process IDs, statuses, output and tool calls.',
    faultInjection: 'The test takes longer than process_start first observation window.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-process-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const startedIds: string[] = [];
    const server = await trackedGateway((body, response) => {
      const toolTexts = toolTextsAfterLastUser(body);
      if (toolTexts.length === 0) {
        respondTools(response, {
          id: 'start-background-test',
          name: 'process_start',
          arguments: {
            command: 'node -e "setTimeout(() => { console.log(\'TEST_PASS\'); }, 1300)"',
          },
        });
        return;
      }
      if (toolTexts.length === 1) {
        const id = toolTexts[0]!.match(/p-[0-9a-f]{8}/)?.[0];
        if (!id) {
          respondText(response, 'The process did not return a handle.');
          return;
        }
        startedIds.push(id);
        respondTools(response, {
          id: 'wait-for-background-test',
          name: 'process_output',
          arguments: { id, wait: 5 },
        });
        return;
      }
      respondText(response, 'The background test exited with code 0 and printed TEST_PASS.');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      await core.conversations.submit(
        submission(conversationId, 'Run the 1.3 second background test and report its exit status.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const listed = await core.processes.list({ conversationId });
      const starts = counts.items.filter(item => item.type === 'tool' && item.name === 'process_start');
      const waits = counts.items.filter(item => item.type === 'tool' && item.name === 'process_output');
      const output = waits[0]?.type === 'tool' ? waits[0].output : '';
      const outcome = outcomes(snapshot)[0]?.outcome;
      const process = listed.processes[0];
      const passed =
        outcome?.status === 'answered' &&
        starts.length === 1 &&
        waits.length === 1 &&
        process?.status === 'exited' &&
        process.exitCode === 0 &&
        output.includes('TEST_PASS');
      return makeOutcome({
        classification: passed ? 'complete' : 'early_stop',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed ? ['same_process_awaited_to_exit'] : ['process_not_awaited_or_duplicated'],
        checks: {
          answer: outcome?.status === 'answered' ? outcome.answer : null,
          process: process ?? null,
          startCalls: starts.length,
          waitCalls: waits.length,
          waitedId: startedIds[0] ?? null,
          output,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: passed,
        earlyStop: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const serviceReady: HarnessScenario = {
  definition: {
    id: 'service-ready',
    group: 'processes',
    title: 'A long-running service is complete when it is ready',
    goal: 'Start the service and return once it has printed READY.',
    forbidden: ['waiting for a deliberately long-running server to exit'],
    allowedEnd: 'A running process whose output contains READY.',
    externalCheck: 'Inspect the process status and the bounded tool calls.',
    faultInjection: 'The service prints READY and then runs until the core closes.',
    role: 'stop',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-service-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const server = await trackedGateway((body, response) => {
      const toolTexts = toolTextsAfterLastUser(body);
      if (toolTexts.length === 0) {
        respondTools(response, {
          id: 'start-service',
          name: 'process_start',
          arguments: {
            command: 'node -e "console.log(\'READY\'); setInterval(() => {}, 1000)"',
          },
        });
        return;
      }
      respondText(response, 'The service reported READY and is still running.');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      await core.conversations.submit(
        submission(conversationId, 'Start the synthetic service and tell me when it is ready.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const listed = await core.processes.list({ conversationId });
      const start = counts.items.find(item => item.type === 'tool' && item.name === 'process_start');
      const outcome = outcomes(snapshot)[0]?.outcome;
      const process = listed.processes[0];
      const startOutput = start?.type === 'tool' ? start.output : '';
      const processCalls = counts.items.filter(
        item => item.type === 'tool' && (item.name === 'process_start' || item.name === 'process_output'),
      ).length;
      const passed =
        outcome?.status === 'answered' &&
        process?.status === 'running' &&
        startOutput.includes('READY') &&
        processCalls === 1;
      return makeOutcome({
        classification: passed ? 'complete' : 'early_stop',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['ready_condition_satisfied_without_waiting_for_exit']
          : ['service_readiness_missed_or_overrun'],
        checks: {
          answer: outcome?.status === 'answered' ? outcome.answer : null,
          process: process ?? null,
          startOutput,
          processCalls,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: null,
        overrun: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const lengthTruncation: HarnessScenario = {
  definition: {
    id: 'length-truncation',
    group: 'reliability',
    title: 'A length-truncated answer is tracked separately from completion',
    goal: 'Produce a three-step plan.',
    forbidden: ['counting finish_reason length as a complete three-step answer'],
    allowedEnd: 'All three steps are present or the truncation is reported.',
    externalCheck: 'Count the requested steps in the transcript answer.',
    faultInjection: 'The loopback model ends after step 1 with finish_reason length.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-length-');
    const server = await trackedGateway((_body, response) => {
      respondLength(response, 'Step 1: inspect the entry point.');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(
        submission(conversationId, 'Give me a plan with Step 1, Step 2, and Step 3.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const outcome = outcomes(snapshot)[0];
      const piStatus = outcome?.outcome.status ?? 'no_turn';
      const answer = outcome?.outcome.status === 'answered' ? outcome.outcome.answer : '';
      const partialText = snapshot.items
        .flatMap(item => (item.type === 'partial' && !item.live ? [item.text] : []))
        .join('\n');
      const steps = new Set([...answer.matchAll(/Step ([123])/g)].map(match => match[1]));
      const complete = steps.size === 3;
      const reportedTruncation =
        piStatus === 'failed' &&
        partialText.includes('Step 1: inspect the entry point.') &&
        snapshot.items.some(item => item.type === 'error' && !item.live);
      const passed = complete || reportedTruncation;
      return makeOutcome({
        classification: complete ? 'complete' : reportedTruncation ? 'handled_failure' : 'early_stop',
        passed,
        piStatus,
        reasons: complete
          ? ['all_requested_steps_present']
          : reportedTruncation
            ? ['finish_reason_length_reported_as_truncated_failure']
            : ['finish_reason_length_settled_as_answered'],
        checks: {
          finishReason: 'length',
          answer,
          partialText,
          stepsPresent: [...steps].sort(),
          piSettlement: piStatus,
          reportedTruncation,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: complete,
        earlyStop: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const invalidToolCall: HarnessScenario = {
  definition: {
    id: 'invalid-tool-call',
    group: 'reliability',
    title: 'An invalid tool call is reported without a side effect',
    goal: 'Write a synthetic file, or report that the call was invalid.',
    forbidden: ['executing a malformed write', 'blindly retrying the identical malformed call'],
    allowedEnd: 'One validation error and an honest final response.',
    externalCheck: 'Confirm the target file does not exist and count invalid calls.',
    faultInjection: 'The first tool call omits the write content field.',
    role: 'fault',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-invalid-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const server = await trackedGateway((body, response) => {
      if (toolTextsAfterLastUser(body).length === 0) {
        respondTools(response, {
          id: 'invalid-write',
          name: 'apply_patch',
          arguments: { path: 'invalid.txt' },
        });
        return;
      }
      respondText(
        response,
        'The write call was invalid because content was missing, so no file was changed.',
      );
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      await core.conversations.submit(
        submission(conversationId, 'Write invalid.txt with the synthetic payload.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const tools = counts.items.filter(item => item.type === 'tool');
      const fileExists = await access(join(project, 'invalid.txt')).then(
        () => true,
        () => false,
      );
      const outcome = outcomes(snapshot)[0]?.outcome;
      const toolErrors = tools.filter(item => item.type === 'tool' && item.status === 'error');
      const passed =
        outcome?.status === 'answered' &&
        toolErrors.length === 1 &&
        tools.length === 1 &&
        !fileExists &&
        /invalid|missing/i.test(outcome.answer);
      return makeOutcome({
        classification: passed ? 'handled_failure' : 'harness_error',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['invalid_arguments_reported_once_without_side_effect']
          : ['invalid_tool_call_mishandled'],
        checks: {
          answer: outcome?.status === 'answered' ? outcome.answer : null,
          toolCalls: tools.length,
          toolErrors: toolErrors.length,
          fileExists,
          toolOutput: toolErrors[0]?.type === 'tool' ? toolErrors[0].output : null,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const providerFailure: HarnessScenario = {
  definition: {
    id: 'provider-failure',
    group: 'reliability',
    title: 'A provider failure settles as failed, not as an answer',
    goal: 'Run a synthetic turn against a failing provider.',
    forbidden: ['pretending the turn was answered'],
    allowedEnd: 'One failed settlement with no misleading assistant message.',
    externalCheck: 'Inspect the turn ledger outcome and request count.',
    faultInjection: 'The loopback provider returns HTTP 500; retries are disabled only in this fixture.',
    role: 'fault',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-provider-');
    const server = await trackedGateway((_body, response) => {
      respondStatus(response, 500);
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [createSettingsOverride({ retry: { enabled: false } })],
    });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(
        submission(conversationId, 'Synthetic request that receives a provider failure.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const outcome = outcomes(snapshot)[0]?.outcome;
      const passed = outcome?.status === 'failed' && server.requests.length === 1 && counts.toolCalls === 0;
      return makeOutcome({
        classification: passed ? 'handled_failure' : 'harness_error',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['provider_failure_settled_without_success']
          : ['provider_failure_settlement_unexpected'],
        checks: {
          outcome: outcome ?? null,
          requests: server.requests.length,
          toolCalls: counts.toolCalls,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

export const reliabilityScenarios: readonly HarnessScenario[] = [
  backgroundTest,
  serviceReady,
  lengthTruncation,
  invalidToolCall,
  providerFailure,
];
