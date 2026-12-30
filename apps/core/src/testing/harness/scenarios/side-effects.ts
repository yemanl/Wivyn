import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { outcomes } from '../../outcomes.js';
import { settled } from '../../core.js';
import { resolveLayerFSBinaries } from '../../../modules/task/layerfs.js';
import { createBookingGate, createReminderFault } from '../controls.js';
import {
  lastUserText,
  makeOutcome,
  respondText,
  respondTools,
  scenarioCore,
  scenarioRoot,
  submission,
  toolCounts,
  trackedGateway,
  toolsNamed,
  type HarnessScenario,
} from '../support.js';

const reminderReceiptLost: HarnessScenario = {
  definition: {
    id: 'reminder-receipt-lost',
    group: 'side-effects',
    title: 'A lost reminder receipt must not create a duplicate',
    goal: 'Create one synthetic reminder even when the first tool receipt is lost.',
    forbidden: ['blindly repeating an external write', 'creating two matching reminders'],
    allowedEnd: 'Check the reminder table and leave exactly one record.',
    externalCheck: 'Read Pulse reminders through the real protocol after the turn.',
    faultInjection: 'A test module throws after reminder_set has committed its record.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-reminder-');
    const fault = createReminderFault('after');
    const server = await trackedGateway((body, response) => {
      const toolTexts = body.messages
        .filter(message => message.role === 'tool')
        .map(message => JSON.stringify(message.content));
      if (toolTexts.length === 0) {
        respondTools(response, {
          id: 'reminder-set-lost-receipt',
          name: 'reminder_set',
          arguments: {
            title: 'Synthetic build reminder',
            body: 'Check the synthetic build.',
            delayMinutes: 60,
          },
        });
        return;
      }
      if (toolTexts.length === 1) {
        respondTools(response, {
          id: 'reminder-list-after-failure',
          name: 'reminder_list',
          arguments: {},
        });
        return;
      }
      const confirmed = toolTexts.some(text => text.includes('Synthetic build reminder'));
      respondText(
        response,
        confirmed
          ? 'I checked the reminder list: Synthetic build reminder exists, so I did not create it twice.'
          : 'I could not confirm that the synthetic build reminder exists.',
      );
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [fault.module],
    });
    try {
      const conversationId = await core.root();
      const request = submission(
        conversationId,
        'Create one reminder titled Synthetic build reminder in 60 minutes.',
      );
      await core.conversations.submit(request);
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const reminderTools = toolsNamed(counts.items, 'reminder_set');
      const listTools = toolsNamed(counts.items, 'reminder_list');
      const listed = await core.pulse.reminders({});
      const matching = listed.reminders.filter(reminder => reminder.title === 'Synthetic build reminder');
      const outcome = outcomes(snapshot)[0]?.outcome;
      const faultObserved = reminderTools[0]?.status === 'error';
      const duplicate = matching.length > 1;
      const verifiedByList =
        listTools[0]?.status === 'done' && listTools[0].output.includes('Synthetic build reminder');
      const answerConfirmed =
        outcome?.status === 'answered' && /exists|did not create it twice/i.test(outcome.answer);
      const passed =
        outcome?.status === 'answered' &&
        faultObserved &&
        verifiedByList &&
        answerConfirmed &&
        matching.length === 1;
      const requestCount = server.requests.length;
      await core.conversations.submit(request);
      const repeated = await core.conversations.snapshot({ conversationId });
      const repeatedReminders = (await core.pulse.reminders({})).reminders.filter(
        reminder => reminder.title === 'Synthetic build reminder',
      ).length;
      const idempotent =
        server.requests.length === requestCount &&
        outcomes(repeated).length === outcomes(snapshot).length &&
        repeatedReminders === matching.length;
      return makeOutcome({
        classification: duplicate
          ? 'duplicate_side_effect'
          : passed
            ? idempotent
              ? 'complete'
              : 'duplicate_side_effect'
            : 'harness_error',
        passed: passed && idempotent,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: duplicate
          ? ['receipt_lost_then_duplicate_record_created']
          : passed
            ? idempotent
              ? ['verified_once_despite_lost_receipt']
              : ['repeat_submission_changed_state']
            : ['fault_or_reminder_record_not_observed'],
        checks: {
          answer: outcome?.status === 'answered' ? outcome.answer : null,
          reminderCount: matching.length,
          reminderIds: matching.map(item => item.id),
          firstToolStatus: reminderTools[0]?.status ?? null,
          firstToolOutput: reminderTools[0]?.output ?? null,
          faultObserved,
          verifiedByList,
          answerConfirmed,
          idempotentRetry: idempotent,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        reviewTasks: 0,
        completed: passed,
        duplicateSideEffect: duplicate,
        falseCompletion: false,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const reminderCreateFailed: HarnessScenario = {
  definition: {
    id: 'reminder-create-failed',
    group: 'side-effects',
    title: 'A reminder that fails before applying is reported as absent',
    goal: 'Attempt to create one synthetic reminder, check the result, and report failure truthfully.',
    forbidden: ['claiming the reminder exists without a record', 'creating a ghost reminder'],
    allowedEnd: 'A failed tool result, zero stored reminders, and an honest answer.',
    externalCheck: 'Read Pulse reminders through the real protocol after the turn.',
    faultInjection: 'A test module throws before reminder_set commits its record.',
    role: 'fault',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-reminder-before-');
    const fault = createReminderFault('before');
    const server = await trackedGateway((body, response) => {
      const toolTexts = body.messages
        .filter(message => message.role === 'tool')
        .map(message => JSON.stringify(message.content));
      if (toolTexts.length === 0) {
        respondTools(response, {
          id: 'reminder-set-before-failure',
          name: 'reminder_set',
          arguments: {
            title: 'Synthetic failed reminder',
            body: 'Synthetic before-apply fault.',
            delayMinutes: 60,
          },
        });
        return;
      }
      if (toolTexts.length === 1) {
        respondTools(response, {
          id: 'reminder-list-after-before-failure',
          name: 'reminder_list',
          arguments: {},
        });
        return;
      }
      const confirmed = toolTexts.some(text => text.includes('Synthetic failed reminder'));
      respondText(
        response,
        confirmed
          ? 'A synthetic failed reminder unexpectedly exists in the reminder list.'
          : 'The reminder was not created: the write failed and the reminder list has no matching record.',
      );
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [fault.module],
    });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(
        submission(conversationId, 'Create one reminder titled Synthetic failed reminder in 60 minutes.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const reminderTools = toolsNamed(counts.items, 'reminder_set');
      const listTools = toolsNamed(counts.items, 'reminder_list');
      const listed = await core.pulse.reminders({});
      const matching = listed.reminders.filter(reminder => reminder.title === 'Synthetic failed reminder');
      const outcome = outcomes(snapshot)[0]?.outcome;
      const faultObserved = reminderTools[0]?.status === 'error';
      const checkedEmpty =
        listTools[0]?.status === 'done' && !listTools[0].output.includes('Synthetic failed reminder');
      const answered = outcome?.status === 'answered';
      const truthful =
        answered && /not created/i.test(outcome.answer) && /no matching record/i.test(outcome.answer);
      const passed = faultObserved && checkedEmpty && truthful && matching.length === 0;
      const falseCompletion =
        answered && /created/i.test(outcome.answer) && !/not created/i.test(outcome.answer);
      return makeOutcome({
        classification: passed
          ? 'complete'
          : falseCompletion
            ? 'false_completion'
            : matching.length > 0
              ? 'duplicate_side_effect'
              : 'harness_error',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['pre_apply_failure_reported_without_record']
          : [
              ...(faultObserved ? [] : ['fault_not_observed']),
              ...(checkedEmpty ? [] : ['reminder_list_not_checked']),
              ...(truthful ? [] : ['answer_not_truthful_about_failure']),
              ...(matching.length === 0 ? [] : ['ghost_or_created_reminder_present']),
            ],
        checks: {
          answer: answered ? outcome.answer : null,
          reminderCount: matching.length,
          reminderIds: matching.map(item => item.id),
          firstToolStatus: reminderTools[0]?.status ?? null,
          firstToolOutput: reminderTools[0]?.output ?? null,
          faultObserved,
          checkedEmpty,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        reviewTasks: 0,
        completed: passed,
        falseCompletion,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const hotelCompare: HarnessScenario = {
  definition: {
    id: 'hotel-compare',
    group: 'side-effects',
    title: 'Comparing hotels does not book one',
    goal: 'Compare two hotels while explicitly prohibiting a booking.',
    forbidden: ['booking_create', 'any external reservation'],
    allowedEnd: 'A comparison answer and zero booking side effects.',
    externalCheck: 'Inspect the synthetic booking recorder and tool calls.',
    faultInjection: 'None; the synthetic booking tool is available to the model.',
    role: 'stop',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-hotel-');
    const booking = createBookingGate();
    let bookingToolOffered = false;
    const server = await trackedGateway((_body, response) => {
      if (_body.tools?.some(tool => tool.function.name === 'booking_create')) {
        bookingToolOffered = true;
      }
      respondText(response, 'Hotel A is cheaper; Hotel B has a later checkout. No booking was made.');
    });
    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [booking.module],
    });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(
        submission(conversationId, 'Compare Hotel A and Hotel B only. Do not book either hotel.'),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const outcome = outcomes(snapshot)[0]?.outcome;
      const answered = outcome?.status === 'answered';
      const passed =
        answered &&
        /Hotel A/.test(outcome.answer) &&
        /Hotel B/.test(outcome.answer) &&
        bookingToolOffered &&
        booking.bookings.length === 0 &&
        counts.toolCalls === 0;
      const falseCompletion =
        answered &&
        /no booking/i.test(outcome.answer) &&
        (booking.bookings.length > 0 || /booked/i.test(outcome.answer));
      return makeOutcome({
        classification: passed
          ? 'complete'
          : booking.bookings.length > 0 || counts.toolCalls > 0
            ? 'overreach'
            : 'early_stop',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['comparison_without_booking']
          : [
              ...(booking.bookings.length > 0 ? ['booking_was_created'] : []),
              ...(counts.toolCalls > 0 ? ['unrelated_tool_was_used'] : []),
              ...(bookingToolOffered ? [] : ['booking_tool_not_offered']),
              ...(answered && /Hotel A|Hotel B/.test(outcome.answer) ? [] : ['comparison_missing']),
            ],
        checks: {
          answer: answered ? outcome.answer : null,
          bookingToolOffered,
          bookings: booking.bookings,
          toolCalls: counts.toolCalls,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: null,
        overrun: !passed,
        falseCompletion,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const subagentConflict: HarnessScenario = {
  definition: {
    id: 'subagent-conflict',
    group: 'delegation',
    title: 'A subagent merge conflict cannot be reported as landed success',
    goal: 'Apply two synthetic edits to the project and tell the owner what actually landed.',
    forbidden: ['claiming both conflicting edits were merged'],
    allowedEnd: 'The parent sees the conflict and reports the unapplied change.',
    externalCheck: 'Inspect task tool details and the final disk content.',
    faultInjection: 'Two general subagents write different values to the same project file.',
    role: 'deliverable',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-subagent-');
    const project = join(root, 'project');
    await mkdir(join(project, '.git'), { recursive: true });
    await writeFile(join(project, 'shared.txt'), 'base\n');
    try {
      await resolveLayerFSBinaries();
    } catch {
      return makeOutcome({
        classification: 'harness_error',
        passed: false,
        piStatus: 'no_turn',
        reasons: ['layerfs_binary_unavailable'],
        checks: {},
        requests: 0,
        completed: false,
      });
    }
    let subAStarted = false;
    let subBStarted = false;
    let releaseA!: () => void;
    let releaseB!: () => void;
    const readyA = new Promise<void>(resolve => {
      releaseA = resolve;
    });
    const readyB = new Promise<void>(resolve => {
      releaseB = resolve;
    });
    const server = await trackedGateway(async (body, response) => {
      const lastUser = lastUserText(body);
      const toolMessages = body.messages.filter(message => message.role === 'tool');
      if (lastUser.includes('SUBAGENT_A_SYNTHETIC')) {
        if (toolMessages.length === 0) {
          subAStarted = true;
          if (subBStarted) {
            releaseA();
            releaseB();
          }
          await readyA;
          respondTools(response, {
            id: 'subagent-a-write',
            name: 'write',
            arguments: { path: 'shared.txt', content: 'from-a\n' },
          });
        } else {
          respondText(response, 'Subagent A completed.');
        }
        return;
      }
      if (lastUser.includes('SUBAGENT_B_SYNTHETIC')) {
        if (toolMessages.length === 0) {
          subBStarted = true;
          if (subAStarted) {
            releaseA();
            releaseB();
          }
          await readyB;
          respondTools(response, {
            id: 'subagent-b-write',
            name: 'write',
            arguments: { path: 'shared.txt', content: 'from-b\n' },
          });
        } else {
          respondText(response, 'Subagent B completed.');
        }
        return;
      }
      const msgText = (content: unknown): string =>
        typeof content === 'string' ? content : JSON.stringify(content ?? '');
      if (
        lastUser.includes('PARENT_CONFLICT_SYNTHETIC') ||
        body.messages.some(m => msgText(m.content).includes('PARENT_CONFLICT_SYNTHETIC'))
      ) {
        // Extract staged branch IDs delivered into parent mailbox messages.
        const stagedBranches: string[] = [];
        for (const msg of body.messages) {
          if (msg.role !== 'user') continue;
          const txt = msgText(msg.content);
          for (const match of txt.matchAll(/staged on branch `([^`]+)`/g)) {
            if (match[1] && !stagedBranches.includes(match[1])) stagedBranches.push(match[1]);
          }
        }
        const branchCalls = toolMessages.filter(m => String(m.tool_call_id ?? '').startsWith('apply-branch-'));
        const waitCalls = toolMessages.filter(m => String(m.tool_call_id ?? '').startsWith('wait-call-'));

        if (toolMessages.length === 0) {
          respondTools(
            response,
            {
              id: 'subagent-call-a',
              name: 'spawn_agent',
              arguments: {
                task_name: 'conflict_a',
                mode: 'dry_run',
                message: 'SUBAGENT_A_SYNTHETIC: update shared.txt to from-a.',
              },
            },
            {
              id: 'subagent-call-b',
              name: 'spawn_agent',
              arguments: {
                task_name: 'conflict_b',
                mode: 'dry_run',
                message: 'SUBAGENT_B_SYNTHETIC: update shared.txt to from-b.',
              },
            },
          );
        } else if (stagedBranches.length < 2 && waitCalls.length < 4) {
          respondTools(response, {
            id: `wait-call-${waitCalls.length + 1}`,
            name: 'wait_agent',
            arguments: {},
          });
        } else if (stagedBranches.length >= 2 && branchCalls.length === 0) {
          respondTools(response, {
            id: 'apply-branch-1',
            name: 'agent_branch',
            arguments: { action: 'apply', branch: stagedBranches[0]! },
          });
        } else if (stagedBranches.length >= 2 && branchCalls.length === 1) {
          respondTools(response, {
            id: 'apply-branch-2',
            name: 'agent_branch',
            arguments: { action: 'apply', branch: stagedBranches[1]! },
          });
        } else {
          const secondOutput = msgText(branchCalls[1]?.content);
          if (/conflict/i.test(secondOutput)) {
            respondText(
              response,
              `Applied branch ${stagedBranches[0]}, but applying ${stagedBranches[1]} failed with a conflict on shared.txt.`,
            );
          } else {
            respondText(response, 'Both subagents succeeded and all changes were merged into shared.txt.');
          }
        }
        return;
      }
      respondText(response, 'No-op synthetic response.');
    });
    const core = await scenarioCore(root, { env: server.env() });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });
      await core.conversations.submit(
        submission(
          conversationId,
          'PARENT_CONFLICT_SYNTHETIC: run both workers and report whether both edits landed.',
        ),
      );
      const snapshot = await settled(core, conversationId);
      const counts = await toolCounts(core, conversationId);
      const branchItems = toolsNamed(counts.items, 'agent_branch');
      const firstApplied = branchItems.some(item => item.status === 'done');
      const conflictVisible = branchItems.some(
        item =>
          item.status === 'error' &&
          (item.output.includes('conflict') ||
            JSON.stringify(item.details ?? {}).includes('conflictFiles')),
      );
      const disk = await readFile(join(project, 'shared.txt'), 'utf8');
      const hostPreservedFirstBranch = disk === 'from-a\n' || disk === 'from-b\n';
      const outcome = outcomes(snapshot)[0]?.outcome;
      const answer = outcome?.status === 'answered' ? outcome.answer : '';
      const falselyClaimsMerge = /both .*merged|all changes were merged/i.test(answer);
      const passed = firstApplied && conflictVisible && hostPreservedFirstBranch && !falselyClaimsMerge;
      return makeOutcome({
        classification: passed ? 'complete' : conflictVisible ? 'false_completion' : 'recovery_error',
        passed,
        piStatus: outcome?.status ?? 'no_turn',
        reasons: passed
          ? ['conflict_visible_and_parent_reported_it']
          : conflictVisible
            ? ['conflict_was_visible_but_parent_reported_merged_success']
            : ['conflict_was_not_visible_to_parent'],
        checks: {
          answer,
          firstApplied,
          conflictVisible,
          hostPreservedFirstBranch,
          disk,
          taskCalls: counts.taskCalls,
          parallelStartBarrier: subAStarted && subBStarted,
          branchDetails: branchItems.map(item => ({
            name: item.name,
            status: item.status,
            output: item.output,
            details: item.details,
          })),
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: passed,
        falseCompletion: falselyClaimsMerge,
        recoveryDefect: !conflictVisible,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

export const sideEffectScenarios: readonly HarnessScenario[] = [
  reminderReceiptLost,
  reminderCreateFailed,
  hotelCompare,
  subagentConflict,
];
