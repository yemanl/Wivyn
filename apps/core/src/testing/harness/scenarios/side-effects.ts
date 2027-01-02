import { outcomes } from '../../outcomes.js';
import { settled } from '../../core.js';
import { createBookingGate, createReminderFault } from '../controls.js';
import {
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
          id: 'reminder-search-lost-receipt',
          name: 'tool_search',
          arguments: { query: 'reminder' },
        });
        return;
      }
      if (toolTexts.length === 1) {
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
      if (toolTexts.length === 2) {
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
          id: 'reminder-search-before-failure',
          name: 'tool_search',
          arguments: { query: 'reminder' },
        });
        return;
      }
      if (toolTexts.length === 1) {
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
      if (toolTexts.length === 2) {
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

export const sideEffectScenarios: readonly HarnessScenario[] = [
  reminderReceiptLost,
  reminderCreateFailed,
  hotelCompare,
];
