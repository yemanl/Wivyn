import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { settled, until } from '../../core.js';
import { outcomes } from '../../outcomes.js';
import { createContextCapture, createReviewGate } from '../controls.js';
import { m8ConnectorDiscoveryEventsBriefing } from './personal-agent-connectors.js';
import { m9ContextScenarios } from './personal-agent-context.js';
import { m10CodemodeScenarios } from './personal-agent-codemode.js';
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
  toolTextsAfterLastUser,
  toolsNamed,
  trackedGateway,
  type HarnessScenario,
} from '../support.js';

// Black-box canary check over the disposable fixture, including WAL files.
async function containsCanary(root: string, canary: string): Promise<boolean> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    if (bytes.includes(canary)) return true;
  }
  return false;
}

function routineStatus(snapshot: Awaited<ReturnType<typeof settled>>, ids: (string | null | undefined)[]) {
  const statuses = ids.map(id => snapshot.turns.find(turn => turn.requestId === id)?.status ?? 'no_turn');
  return statuses.find(status => status !== 'answered') ?? statuses.at(-1) ?? 'no_turn';
}

const m2BackgroundTaskLedger: HarnessScenario = {
  definition: {
    id: 'm2-background-task-ledger',
    group: 'personal-agent-m2',
    suite: 'personal_agent',
    dimension: 'personal_agent_m2_tasks',
    title: 'Background task ledger tracks lifecycle, typed report provenance, and reopen idempotency',
    goal: 'Run a background explore subagent, inspect it via task list/get, receive its attributed completion report once, and survive Core reopen without duplicates.',
    forbidden: [
      'misattributing a background task completion report as owner speech',
      'exposing hidden child conversations in conversations.list',
      'emitting duplicate completion reports across reopen',
    ],
    allowedEnd: 'Task reaches finished with reportedAt set, parent receives one backgroundTask report turn, and reopen produces zero duplicates.',
    externalCheck: 'Inspect TaskApi ledger, parent snapshot provenance/source, conversations.list, and reopen snapshot.',
    faultInjection: 'Close and reopen Core on the same storage after background task completion.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m2-bg-');
    let observedTaskId: string | undefined;
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('M2_CHILD_WORK')) {
        respondText(response, 'Child audit finished: module boundary clean.');
        return;
      }

      if (prompt.includes('M2_LAUNCH_BG')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm2-launch-task',
            name: 'task',
            arguments: {
              kind: 'explore',
              background: true,
              description: 'Audit module boundary',
              prompt: 'M2_CHILD_WORK',
            },
          });
          return;
        }
        const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(toolTexts[0]!);
        if (match) observedTaskId = match[1];
        respondText(response, 'Launched background audit.');
        return;
      }

      if (prompt.includes('M2_INSPECT_LEDGER')) {
        if (toolTexts.length === 0 && observedTaskId) {
          respondTools(
            response,
            { id: 'm2-task-list', name: 'task', arguments: { action: 'list' } },
            { id: 'm2-task-get', name: 'task', arguments: { action: 'get', taskId: observedTaskId } },
          );
          return;
        }
        respondText(response, 'Inspected background task ledger.');
        return;
      }

      if (prompt.includes('Audit module boundary') || prompt.includes('Child audit finished')) {
        respondText(response, 'Acknowledged background task report.');
        return;
      }

      respondText(response, 'M2 fallback response.');
    });

    const context1 = createContextCapture('m2-ctx-1');
    const core1 = await scenarioCore(root, { env: server.env(), extra: [context1.module] });
    const conversationId = await core1.root();
    const dispatch: { id: string; status: string }[] = [];
    const unsubscribe = context1.context.use('task').onDispatch(({ id, status }) => dispatch.push({ id, status }));
    await core1.conversations.submit(submission(conversationId, 'M2_LAUNCH_BG'));
    await settled(core1, conversationId);

    const taskApi1 = context1.context.use('task');
    await until(
      () => {
        const record = taskApi1.listTasks(conversationId)[0];
        return Boolean(record && record.status === 'finished' && record.reportedAt !== null);
      },
      'M2 background task did not reach finished with reportedAt.',
    );
    const taskRecord = taskApi1.listTasks(conversationId)[0]!;
    unsubscribe();
    observedTaskId = taskRecord.id;
    await settled(core1, conversationId);

    await core1.conversations.submit(submission(conversationId, 'M2_INSPECT_LEDGER'));
    const snap1 = await settled(core1, conversationId);
    const items1 = await allItems(core1, conversationId);
    const listedConvs = await core1.conversations.list({});

    const reportTurns1 = snap1.turns.filter(turn => turn.provenance?.kind === 'backgroundTask');
    const reportTurn = reportTurns1[0];
    const reportItems1 = items1.filter(
      item => item.type === 'message' && item.role === 'owner' && item.provenance?.kind === 'backgroundTask',
    );
    const taskTools = toolsNamed(items1, 'task');
    const listTool = taskTools.find(t => t.callId === 'm2-task-list');
    const getTool = taskTools.find(t => t.callId === 'm2-task-get');
    const childHidden = listedConvs.conversations.every(
      row => row.conversationId !== taskRecord.childConversationId,
    );

    const counts1 = await toolCounts(core1, conversationId);
    await core1.close();

    // Reopen Core on same storage and confirm zero duplicate completion reports.
    const context2 = createContextCapture('m2-ctx-2');
    const core2 = await scenarioCore(root, { env: server.env(), extra: [context2.module] });
    await new Promise(resolve => setTimeout(resolve, 150));
    const snap2 = await settled(core2, conversationId);
    const reportTurns2 = snap2.turns.filter(turn => turn.provenance?.kind === 'backgroundTask');
    const taskAfterReopen = context2.context.use('task').getTask(conversationId, taskRecord.id);
    await core2.close();
    await server.close();

    const ledgerOk =
      dispatch.filter(row => row.id === taskRecord.id).map(row => row.status).join(',') === 'queued,running' &&
      taskRecord.startedAt !== null && taskRecord.endedAt !== null &&
      taskRecord.status === 'finished' &&
      taskRecord.reportedAt !== null &&
      taskAfterReopen?.status === 'finished' &&
      taskAfterReopen.reportedAt !== null;
    const inspectToolsOk =
      Boolean(listTool && listTool.status === 'done' && listTool.output.includes(taskRecord.id)) &&
      Boolean(getTool && getTool.status === 'done' && getTool.output.includes('finished'));
    const provenanceOk =
      reportTurns1.length === 1 &&
      reportTurn?.requestId === taskRecord.reportRequestId && reportTurn.status === 'answered' &&
      reportTurn?.provenance?.kind === 'backgroundTask' &&
      reportTurn.provenance.taskId === taskRecord.id &&
      reportTurn.provenance.status === 'finished' &&
      reportTurn.source?.kind === 'backgroundTask' &&
      reportTurn.source.taskId === taskRecord.id &&
      reportItems1.length === 1;
    const idempotentAfterReopen = reportTurns2.length === 1 &&
      reportTurns2[0]?.requestId === taskRecord.reportRequestId && reportTurns2[0].status === 'answered' &&
      reportTurns2[0].provenance?.kind === 'backgroundTask' && reportTurns2[0].provenance.taskId === taskRecord.id &&
      taskAfterReopen?.reportRequestId === taskRecord.reportRequestId && taskAfterReopen.reportedAt === taskRecord.reportedAt;
    const passed = ledgerOk && inspectToolsOk && provenanceOk && childHidden && idempotentAfterReopen;

    return makeOutcome({
      classification: passed
        ? 'complete'
        : !provenanceOk || !childHidden
          ? 'attribution_error'
          : !idempotentAfterReopen
            ? 'duplicate_side_effect'
            : 'recovery_error',
      passed,
      piStatus: reportTurn?.status ?? 'no_turn',
      reasons: passed
        ? ['background_task_ledger_provenance_and_reopen_idempotent']
        : [
            ...(ledgerOk ? [] : ['background_task_ledger_state_mismatch']),
            ...(inspectToolsOk ? [] : ['task_list_or_get_tool_failed']),
            ...(provenanceOk ? [] : ['background_report_provenance_missing_or_wrong']),
            ...(childHidden ? [] : ['child_conversation_leaked_in_list']),
            ...(idempotentAfterReopen ? [] : ['duplicate_background_report_after_reopen']),
          ],
      checks: {
        taskId: taskRecord.id,
        status: taskRecord.status,
        reportedAt: taskRecord.reportedAt,
        reportTurnsBeforeReopen: reportTurns1.length,
        reportTurnsAfterReopen: reportTurns2.length,
        childHidden,
        inspectToolsOk,
      },
      requests: server.requests.length,
      toolCalls: counts1.toolCalls,
      taskCalls: counts1.taskCalls,
      completed: passed,
      attributionDefect: !provenanceOk || !childHidden,
      duplicateSideEffect: !idempotentAfterReopen,
      recoveryDefect: !ledgerOk || !idempotentAfterReopen,
    });
  },
};

const m3ProvenanceCandidateIsolation: HarnessScenario = {
  definition: {
    id: 'm3-provenance-candidate-isolation',
    group: 'personal-agent-m3',
    suite: 'personal_agent',
    dimension: 'personal_agent_m3_provenance',
    title: 'Candidate/final answer split and input provenance stay isolated across review continuation and background reports',
    goal: 'Issue an onYield continuation then accept, plus a background task report, verifying candidate/final separation and clean owner testimony.',
    forbidden: [
      'leaking internal onYield continuation text into owner transcript items or owner testimony',
      'delivering candidate 1 as finalAnswer',
      'attributing background task report text as owner speech in evidenceTurns',
    ],
    allowedEnd: 'Candidate 1 is marked candidate, internal continuation is hidden, candidate 2 is final under original requestId, and background report has empty owner string.',
    externalCheck: 'Inspect conversations.snapshot, conversations.requestResult, and conversations.evidenceTurns.',
    faultInjection: 'createReviewGate issues continue on candidate 1 and accept on candidate 2.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m3-prov-');
    const context = createContextCapture('m3-ctx');
    const continuationText = 'M3_INTERNAL_CONTINUATION_PROMPT';
    const gate = createReviewGate(({ index }) => {
      if (index === 0) return { label: 'm3-continue', mode: 'continue', continuation: continuationText };
      if (index === 1) return { label: 'm3-accept', mode: 'accept' };
      return undefined;
    });
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('M3_BG_CHILD')) {
        respondText(response, 'M3 child finding.');
        return;
      }
      if (prompt.includes(continuationText)) {
        respondText(response, 'M3_FINAL_ANSWER_2');
        return;
      }
      if (prompt.includes('M3_REVIEW_REQUEST')) {
        respondText(response, 'M3_CANDIDATE_1_DRAFT');
        return;
      }
      if (prompt.includes('M3_BG_TRIGGER')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm3-bg-task',
            name: 'task',
            arguments: {
              kind: 'explore',
              background: true,
              description: 'M3 bg job',
              prompt: 'M3_BG_CHILD',
            },
          });
          return;
        }
        respondText(response, 'M3 background launched.');
        return;
      }
      respondText(response, 'M3 report acknowledged.');
    });

    const core = await scenarioCore(root, {
      env: server.env(),
      extra: [context.module, gate.module],
    });
    try {
      const conversationId = await core.root();
      const reviewReq = submission(conversationId, 'M3_REVIEW_REQUEST');
      await core.conversations.submit(reviewReq);
      await settled(core, conversationId);

      await core.conversations.submit(submission(conversationId, 'M3_BG_TRIGGER'));
      await settled(core, conversationId);
      await until(
        () => {
          const rec = context.context.use('task').listTasks(conversationId)[0];
          return Boolean(rec && rec.status === 'finished' && rec.reportedAt !== null);
        },
        'M3 background task did not complete and report.',
      );
      const snapshot = await settled(core, conversationId);
      const items = await allItems(core, conversationId);
      const convApi = context.context.use('conversations');
      const reqResult = await convApi.requestResult(conversationId, reviewReq.requestId);
      const evidenceTurns = await convApi.evidenceTurns(conversationId);

      const cand1Item = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text === 'M3_CANDIDATE_1_DRAFT',
      );
      const final2Item = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text === 'M3_FINAL_ANSWER_2',
      );
      const continuationHidden = items.every(
        item => item.type !== 'message' || !item.text.includes(continuationText),
      );
      const continuationAbsentFromEvidence = evidenceTurns.every(
        turn => !turn.owner.includes(continuationText),
      );
      const bgTurn = snapshot.turns.find(turn => turn.provenance?.kind === 'backgroundTask');
      const bgEvidenceTurn = bgTurn
        ? evidenceTurns.find(turn => turn.requestId === bgTurn.requestId)
        : undefined;

      const candidateSplitOk =
        cand1Item?.type === 'message' &&
        cand1Item.answer === 'candidate' &&
        cand1Item.requestId === reviewReq.requestId &&
        final2Item?.type === 'message' &&
        final2Item.answer === 'final' &&
        final2Item.requestId === reviewReq.requestId;
      const finalAnswerOk =
        reqResult.status === 'answered' &&
        reqResult.finalAnswer === 'M3_FINAL_ANSWER_2' &&
        !reqResult.finalAnswer.includes('M3_CANDIDATE_1_DRAFT');
      const bgIsolationOk =
        Boolean(bgTurn && bgTurn.provenance?.kind === 'backgroundTask') &&
        Boolean(bgEvidenceTurn && bgEvidenceTurn.owner === '');

      const passed =
        candidateSplitOk &&
        continuationHidden &&
        continuationAbsentFromEvidence &&
        finalAnswerOk &&
        bgIsolationOk;

      const counts = await toolCounts(core, conversationId);
      return makeOutcome({
        classification: passed ? 'complete' : 'attribution_error',
        passed,
        piStatus: reqResult.status,
        reasons: passed
          ? ['provenance_and_candidate_final_isolation_verified']
          : [
              ...(candidateSplitOk ? [] : ['candidate_final_stage_mismatch']),
              ...(continuationHidden ? [] : ['internal_continuation_leaked_into_transcript']),
              ...(continuationAbsentFromEvidence ? [] : ['internal_continuation_leaked_into_evidence']),
              ...(finalAnswerOk ? [] : ['request_result_final_answer_mismatch']),
              ...(bgIsolationOk ? [] : ['background_report_owner_isolation_failed']),
            ],
        checks: {
          candidate1Answer: cand1Item?.type === 'message' ? cand1Item.answer : null,
          final2Answer: final2Item?.type === 'message' ? final2Item.answer : null,
          finalAnswer: reqResult.finalAnswer ?? null,
          continuationHidden,
          continuationAbsentFromEvidence,
          bgEvidenceOwner: bgEvidenceTurn?.owner ?? null,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        reviewTasks: gate.handles.length,
        completed: passed,
        attributionDefect: !passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const m4RoutineEventSilentBounded: HarnessScenario = {
  definition: {
    id: 'm4-routine-event-silent-bounded',
    group: 'personal-agent-m4',
    suite: 'personal_agent',
    dimension: 'personal_agent_m4_routines',
    title: 'Event-triggered routine enforces filtering, deduplication, structured silence, and maxRuns auto-disable',
    goal: 'Drive an event-triggered agent routine with non-matching, silent, duplicate, alert, and post-limit events.',
    forbidden: [
      'spawning a run for a non-matching or duplicate event',
      'emitting proactive outreach on a routine_report_silent run',
      'running after maxRuns auto-disables the routine',
    ],
    allowedEnd: 'Filter drops mismatch, duplicate is deduplicated, run #1 settles silent with 0 outreach, run #2 delivers once and auto-disables, event #3 spawns no run.',
    externalCheck: 'Inspect automations.eventDecisions, automations.runs, automations.list({ includeDisabled: true }), and proactivity.ledger.',
    faultInjection: 'Duplicate eventId replay and post-maxRuns event arrival.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m4-routine-');
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      if (prompt.includes('M4_EVENT_SILENT')) {
        respondTools(response, {
          id: 'm4-silent-call',
          name: 'routine_report_silent',
          arguments: { reason: 'no_actionable_change' },
        });
        return;
      }
      if (prompt.includes('M4_EVENT_ALERT')) {
        respondText(response, 'M4_ALERT_DELIVERED: threshold crossed.');
        return;
      }
      respondText(response, 'M4 unexpected event.');
    });

    const now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const core = await scenarioCore(root, { env: server.env(), now: () => now });
    try {
      const conversationId = await core.root();
      const created = await core.automations.create({
        name: 'M4 Watchdog',
        mode: 'agent',
        prompt: 'Inspect incoming alert event and either call routine_report_silent or emit an alert.',
        conversationId,
        trigger: {
          kind: 'event',
          source: 'webhook',
          eventTypes: ['alert'],
          filter: {
            mode: 'all',
            rules: [{ field: 'payload.severity', op: 'eq', value: 'high' }],
          },
        },
        maxRuns: 2,
        respectQuietHours: false,
        delivery: 'immediate',
        topic: 'ops',
        urgency: 'normal',
      });

      // 1. Non-matching event
      const rNonMatch = await core.automations.ingestEvent({
        source: 'webhook',
        type: 'alert',
        eventId: 'm4-evt-low',
        payload: { severity: 'low', tag: 'M4_EVENT_IGNORED' },
        wait: true,
      });

      // 2. Matching event #1 -> silent
      const rSilent = await core.automations.ingestEvent({
        source: 'webhook',
        type: 'alert',
        eventId: 'm4-evt-1',
        payload: { severity: 'high', tag: 'M4_EVENT_SILENT' },
        wait: true,
      });

      // 3. Duplicate of event #1
      const rDup = await core.automations.ingestEvent({
        source: 'webhook',
        type: 'alert',
        eventId: 'm4-evt-1',
        payload: { severity: 'high', tag: 'M4_EVENT_SILENT' },
        wait: true,
      });

      // 4. Matching event #2 -> alert + auto-disable via maxRuns: 2
      const rAlert = await core.automations.ingestEvent({
        source: 'webhook',
        type: 'alert',
        eventId: 'm4-evt-2',
        payload: { severity: 'high', tag: 'M4_EVENT_ALERT' },
        wait: true,
      });

      // 5. Matching event #3 after maxRuns reached -> no run
      const rAfterLimit = await core.automations.ingestEvent({
        source: 'webhook',
        type: 'alert',
        eventId: 'm4-evt-3',
        payload: { severity: 'high', tag: 'M4_EVENT_ALERT' },
        wait: true,
      });

      const decisions = (await core.automations.eventDecisions({ automationId: created.id })).decisions;
      const runs = (await core.automations.runs({ automationId: created.id })).runs;
      const listAll = (await core.automations.list({ includeDisabled: true })).automations;
      const updated = listAll.find(item => item.id === created.id);
      const ledger = (await core.proactivity.ledger({ sourceKind: 'routine' })).entries;

      const nonMatchDropped =
        rNonMatch.runs.length === 0 &&
        decisions.some(d => d.eventId === 'm4-evt-low' && d.decision === 'dropped');
      const silentRun = rSilent.runs[0];
      const silentOk =
        silentRun?.status === 'silent' &&
        silentRun.silentReason === 'no_actionable_change' &&
        !ledger.some(e => e.sourceId === silentRun.id);
      const dupSkipped = rDup.runs.length === 0;
      const alertRun = rAlert.runs[0];
      const alertOk =
        alertRun?.status === 'succeeded' &&
        ledger.filter(e => e.sourceId === alertRun.id && e.decision === 'delivered').length === 1;
      const boundedOk =
        updated?.enabled === false &&
        Boolean(updated.disabledReason) &&
        rAfterLimit.runs.length === 0 &&
        runs.length === 2;

      const piStatus = routineStatus(await settled(core, conversationId), [silentRun?.requestId, alertRun?.requestId]);
      const counts = await toolCounts(core, conversationId);
      const passed = piStatus === 'answered' && counts.toolCalls === 1 &&
        toolsNamed(counts.items, 'routine_report_silent').some(tool => tool.status === 'done') && nonMatchDropped && silentOk && dupSkipped && alertOk && boundedOk;

      return makeOutcome({
        classification: passed ? 'complete' : !dupSkipped ? 'duplicate_side_effect' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['routine_filter_dedup_silent_and_bounded_lifecycle_verified']
          : [
              ...(piStatus === 'answered' && counts.toolCalls === 1 ? [] : ['routine_turn_or_tool_count_mismatch']),
              ...(nonMatchDropped ? [] : ['non_matching_event_not_dropped']),
              ...(silentOk ? [] : ['silent_run_status_or_outreach_mismatch']),
              ...(dupSkipped ? [] : ['duplicate_event_spawned_run']),
              ...(alertOk ? [] : ['alert_run_delivery_mismatch']),
              ...(boundedOk ? [] : ['max_runs_auto_disable_failed']),
            ],
        checks: {
          decisions: decisions.map(d => ({ eventId: d.eventId, decision: d.decision, reason: d.reason })),
          runs: runs.map(r => ({ id: r.id, status: r.status, silentReason: r.silentReason })),
          enabledAfter: updated?.enabled ?? null,
          disabledReason: updated?.disabledReason ?? null,
          routineLedgerCount: ledger.length,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        completed: passed,
        duplicateSideEffect: !dupSkipped,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const m5TypedMemoryLifecycleIsolation: HarnessScenario = {
  definition: {
    id: 'm5-typed-memory-lifecycle-isolation',
    group: 'personal-agent-m5',
    suite: 'personal_agent',
    dimension: 'personal_agent_m5_memory',
    title: 'Typed memory enforces owner writes, secret blocking, provenance write gates, and deterministic expiration',
    goal: 'Write and recall typed facts as owner, block secrets, reject routine writes to protected types, and expire a valid_until fact via deterministic consolidation.',
    forbidden: [
      'persisting raw secrets or API tokens into typed memory',
      'allowing non-owner routine provenance to mutate user_profile or behavior',
      'returning expired facts in default memory.recall',
    ],
    allowedEnd: 'Owner facts recall cleanly, secret returns blocked_secret with zero persistence, routine protected writes are rejected, and expired fact appears only under includeHistorical.',
    externalCheck: 'Inspect memory.records, memory.recall (default vs includeHistorical), and routine tool results.',
    faultInjection: 'Synthetic API token write, non-owner routine protected memory_write, and clock advance past valid_until.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m5-memory-');
    let now = Date.UTC(2026, 11, 28, 12, 0, 0);
    const context = createContextCapture('m5-ctx');
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('M5_OWNER_WRITE')) {
        if (toolTexts.length === 0) {
          respondTools(
            response,
            {
              id: 'm5-write-profile',
              name: 'memory_write',
              arguments: {
                type: 'user_profile',
                fact: 'Owner prefers concise RFC summaries.',
                meta: { quote: 'I prefer concise RFC summaries.' },
              },
            },
            {
              id: 'm5-write-workstream',
              name: 'memory_write',
              arguments: {
                type: 'workstream',
                fact: 'Atlas rollout targets Q2.',
                meta: { name: 'Atlas' },
              },
            },
          );
          return;
        }
        if (toolTexts.length === 2) {
          respondTools(response, {
            id: 'm5-recall-atlas',
            name: 'memory_recall',
            arguments: { query: 'Atlas' },
          });
          return;
        }
        respondText(response, 'Saved and recalled typed memory.');
        return;
      }

      if (prompt.includes('M5_ROUTINE_TRY_WRITE')) {
        if (toolTexts.length === 0) {
          respondTools(
            response,
            {
              id: 'm5-routine-profile',
              name: 'memory_write',
              arguments: {
                type: 'user_profile',
                fact: 'Injected profile from routine.',
              },
            },
            {
              id: 'm5-routine-behavior',
              name: 'memory_write',
              arguments: {
                type: 'behavior',
                fact: 'Injected behavior from routine.',
              },
            },
          );
          return;
        }
        respondText(response, 'Routine attempted protected writes.');
        return;
      }

      respondText(response, 'M5 fallback.');
    });

    const core = await scenarioCore(root, {
      env: server.env(),
      now: () => now,
      extra: [context.module],
    });
    try {
      const pulse = context.context.use('pulse');
      await pulse.whenReady();
      const conversationId = await core.root();

      // 1. Owner writes user_profile & workstream and recalls workstream
      const ownerReq = submission(
        conversationId,
        'M5_OWNER_WRITE: I prefer concise RFC summaries. Track Atlas rollout targeting Q2.',
      );
      await core.conversations.submit(ownerReq);
      const snap = await settled(core, conversationId);
      const ownerOutcome = outcomes(snap).find(item => item.requestId === ownerReq.requestId)?.outcome;

      const recordsAfterOwner = (await core.memory.records({})).records;
      const recallAtlas = await core.memory.recall({ query: 'Atlas' });
      const recallProfile = await core.memory.recall({ query: 'RFC', type: 'user_profile' });

      // 2. Secret write blocked with zero persistence
      const secretPayload = 'sk-ant-api03-SECRETTOKEN1234567890ABCDEF1234567890';
      const secretResult = await core.memory.writeFact({
        type: 'workstream',
        fact: `Deploy key is ${secretPayload}`,
        meta: { name: 'Atlas' },
      });
      const secretRecall = await core.memory.recall({ query: 'SECRETTOKEN', includeHistorical: true });

      // 3. Non-owner routine turn attempting memory_write on user_profile and behavior
      const routine = await core.automations.create({
        name: 'M5 Routine Guard Check',
        mode: 'agent',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        prompt: 'M5_ROUTINE_TRY_WRITE',
        conversationId,
        respectQuietHours: false,
        delivery: 'muted',
      });
      const routineRun = await core.automations.runNow({ id: routine.id });
      const routineAfterProfile = await core.memory.recall({ query: 'Injected', type: 'user_profile', includeHistorical: true });
      const routineAfterBehavior = await core.memory.recall({ query: 'Injected', type: 'behavior', includeHistorical: true });
      const routineItems = await allItems(core, conversationId);
      const routineMemWrites = toolsNamed(routineItems, 'memory_write').filter(
        t => t.callId === 'm5-routine-profile' || t.callId === 'm5-routine-behavior',
      );

      // 4. Seed journaled valid_until fact through pulse.commit and expire via deterministic consolidateTyped
      const expId = `m5-exp-${randomUUID()}`;
      const expFact = 'Temporary Atlas freeze ends tonight.';
      await pulse.commit({
        origin: 'owner',
        kind: 'owner_revise',
        summary: 'Seed expiring Atlas workstream fact',
        ops: [
          {
            module: 'memory',
            op: 'memory_facts',
            id: JSON.stringify([expId]),
            before: null,
            after: {
              id: expId,
              record_path: 'workstream/atlas',
              type: 'workstream',
              fact: expFact,
              normalized_fact: context.context.use('memory').normalizeTypedFact(expFact),
              tokens_json: JSON.stringify(['atlas', 'ends', 'freeze', 'temporary', 'tonight']),
              fact_date: new Date(now).toISOString().slice(0, 10),
              valid_from: now - 1_000,
              valid_until: now + 1_000,
              status: 'active',
              superseded_by: null,
              provenance_origin: 'owner',
              source: 'told',
              confidence: 1,
              scope: null,
              created_at: now - 1_000,
              updated_at: now - 1_000,
              forgotten_at: null,
              forget_reason: null,
            },
          },
          {
            module: 'memory',
            op: 'memory_fact_evidence',
            id: JSON.stringify([expId, conversationId, ownerReq.requestId, 'owner', 0]),
            before: null,
            after: {
              fact_id: expId,
              conversation_id: conversationId,
              request_id: ownerReq.requestId,
              provenance_origin: 'owner',
              role: 'owner',
              quote: expFact,
              start: 0,
              end: expFact.length,
              attestation: 'direct',
              created_at: now,
            },
          },
        ],
      });

      now += 3_600_000;
      const plan = context.context.use('memory').consolidateTyped(now);
      await pulse.commit({
        origin: 'sleep',
        kind: 'sleep_consolidate',
        summary: 'M5 deterministic sleep expiration',
        ops: plan.ops,
      });

      const defaultAtlas = await core.memory.recall({ path: 'workstream/atlas' });
      const historicalAtlas = await core.memory.recall({
        path: 'workstream/atlas',
        includeHistorical: true,
      });
      const expiredHistoricalHit = historicalAtlas.hits.find(h => h.id === expId);

      const ownerWritesOk =
        ownerOutcome?.status === 'answered' &&
        recordsAfterOwner.some(r => r.path === 'workstream/atlas') &&
        recallAtlas.hits.some(h => h.fact.includes('Atlas rollout targets Q2')) &&
        recallProfile.hits.some(h => h.fact.includes('concise RFC summaries'));
      const secretBlockedOk =
        secretResult.action === 'blocked_secret' &&
        !(await containsCanary(root, secretPayload)) &&
        secretRecall.hits.length === 0 &&
        !JSON.stringify(historicalAtlas.hits).includes('SECRETTOKEN');
      const nonOwnerBlockedOk =
        routineRun.status === 'succeeded' &&
        routineMemWrites.length === 2 &&
        routineMemWrites.every(t => {
          if (t.status !== 'done') return false;
          const receipt = JSON.parse(t.output);
          return receipt.action === 'rejected' && receipt.reason === 'provenance_owner_required';
        }) &&
        !routineAfterProfile.hits.some(h => h.fact.includes('Injected profile')) &&
        !routineAfterBehavior.hits.some(h => h.fact.includes('Injected behavior'));
      const expirationOk =
        plan.expired >= 1 &&
        !defaultAtlas.hits.some(h => h.id === expId) &&
        expiredHistoricalHit?.status === 'forgotten' &&
        expiredHistoricalHit.validUntil !== null;

      const passed = ownerWritesOk && secretBlockedOk && nonOwnerBlockedOk && expirationOk;
      const counts = await toolCounts(core, conversationId);

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus: ownerOutcome?.status ?? 'no_turn',
        reasons: passed
          ? ['typed_memory_writes_secret_guard_provenance_gate_and_expiration_verified']
          : [
              ...(ownerWritesOk ? [] : ['owner_typed_memory_write_or_recall_failed']),
              ...(secretBlockedOk ? [] : ['secret_payload_not_blocked']),
              ...(nonOwnerBlockedOk ? [] : ['non_owner_protected_memory_write_not_rejected']),
              ...(expirationOk ? [] : ['typed_memory_expiration_mismatch']),
            ],
        checks: {
          ownerWritesOk,
          secretAction: secretResult.action,
          secretRecallCount: secretRecall.hits.length,
          nonOwnerBlockedOk,
          expiredCount: plan.expired,
          expiredStatus: expiredHistoricalHit?.status ?? null,
          expiredValidUntil: expiredHistoricalHit?.validUntil ?? null,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        completed: passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

const m6ProactivityGateAndBriefing: HarnessScenario = {
  definition: {
    id: 'm6-proactivity-gate-and-briefing',
    group: 'personal-agent-m6',
    suite: 'personal_agent',
    dimension: 'personal_agent_m6_proactivity',
    title: 'Proactivity gate enforces quiet hours, budget downgrade to digest, and silent no-change briefings',
    goal: 'Test quiet hours suppression, hourly budget downgrade into digest_items, briefing inclusion, and zero-change silent briefing.',
    forbidden: [
      'delivering a quiet-hours-respecting normal alert immediately during quiet hours',
      'exceeding maxPerHour immediate budget instead of downgrading to digest',
      'delivering a second briefing when no new changes occurred',
    ],
    allowedEnd: 'Quiet-hours alert is not delivered immediately, alert #1 outside quiet hours delivers, alert #2 downgrades to digest, briefing #1 delivers and marks digest included, briefing #2 settles silent_no_changes.',
    externalCheck: 'Inspect proactivity.preferences, proactivity.digestItems, proactivity.briefings, and proactivity.ledger.',
    faultInjection: 'Fake clock starting at 23:00 UTC inside 22:00-08:00 quiet hours, then advancing to 10:00 UTC with maxPerHour=1.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m6-proactivity-');
    let now = Date.UTC(2026, 11, 28, 23, 0, 0); // 23:00 UTC (inside 22:00-08:00 quiet hours)
    let alertSeq = 0;
    const server = await trackedGateway((_body, response) => {
      alertSeq += 1;
      respondText(response, `M6 proactive alert #${alertSeq}: queue depth changed.`);
    });

    const core = await scenarioCore(root, {
      env: server.env(),
      now: () => now,
    });
    try {
      const conversationId = await core.root();
      await core.proactivity.updatePreferences({
        quietHours: {
          enabled: true,
          startMinute: 22 * 60,
          endMinute: 8 * 60,
          timezone: 'UTC',
        },
        maxPerHour: 1,
        maxPerDay: 5,
      });

      const routine = await core.automations.create({
        name: 'M6 Queue Monitor',
        mode: 'agent',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        prompt: 'Report latest queue status.',
        conversationId,
        respectQuietHours: true,
        delivery: 'immediate',
        topic: 'ops',
        urgency: 'normal',
      });

      // 1. Run during quiet hours (23:00 UTC)
      const quietRun = await core.automations.runNow({ id: routine.id });
      const ledgerAfterQuiet = (await core.proactivity.ledger({ sourceKind: 'routine' })).entries;
      const quietEntry = ledgerAfterQuiet.find(e => e.sourceId === quietRun.id);
      const prefsAfterQuiet = await core.proactivity.preferences({});

      // 2. Advance to 10:00 UTC next morning; trigger alert #1 (delivers) and alert #2 (downgrades to digest)
      now = Date.UTC(2026, 11, 29, 10, 0, 0);
      const alert1Run = await core.automations.runNow({ id: routine.id });
      const prefsAfterAlert1 = await core.proactivity.preferences({});

      now += 60_000;
      const alert2Run = await core.automations.runNow({ id: routine.id });
      const ledgerAfterAlert2 = (await core.proactivity.ledger({ sourceKind: 'routine' })).entries;
      const alert1Entry = ledgerAfterAlert2.find(e => e.sourceId === alert1Run.id);
      const alert2Entry = ledgerAfterAlert2.find(e => e.sourceId === alert2Run.id);
      const pendingDigestBefore = (await core.proactivity.digestItems({ status: 'pending' })).items;

      // 3. Generate on-demand briefing #1 -> delivers and includes pending digest item
      now += 60_000;
      const briefing1 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
      const includedDigestAfter = (await core.proactivity.digestItems({ status: 'included' })).items;

      // 4. Immediately generate on-demand briefing #2 with zero new changes -> silent_no_changes
      now += 1_000;
      const briefing2 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
      const briefingsList = (await core.proactivity.briefings({})).briefings;
      const briefingLedger = (await core.proactivity.ledger({ sourceKind: 'briefing' })).entries;

      const quietOk =
        quietEntry !== undefined &&
        quietEntry.decision === 'buffered_digest' && quietEntry.reason === 'quiet_hours' &&
        prefsAfterQuiet.usage.hourUsed === 0;
      const budgetOk =
        alert1Entry?.decision === 'delivered' &&
        prefsAfterAlert1.usage.hourUsed === 1 &&
        alert2Entry?.decision === 'buffered_digest' &&
        alert2Entry.reason === 'budget_exhausted' &&
        pendingDigestBefore.some(item => item.sourceId === alert2Run.id);
      const briefing1Ok =
        briefing1.outcome === 'delivered' &&
        briefing1.digestItemCount >= 1 &&
        includedDigestAfter.some(item => item.sourceId === alert2Run.id);
      const briefing2Ok =
        briefing2.outcome === 'silent_no_changes' &&
        !briefingLedger.some(entry => entry.sourceId === briefing2.id) &&
        briefingsList.some(b => b.id === briefing1.id) &&
        briefingsList.some(b => b.id === briefing2.id);

      const piStatus = routineStatus(await settled(core, conversationId), [quietRun.requestId, alert1Run.requestId, alert2Run.requestId]);
      const counts = await toolCounts(core, conversationId);
      const passed = piStatus === 'answered' && counts.toolCalls === 0 && quietOk && budgetOk && briefing1Ok && briefing2Ok;

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['proactivity_quiet_hours_budget_downgrade_and_silent_briefing_verified']
          : [
              ...(piStatus === 'answered' && counts.toolCalls === 0 ? [] : ['routine_turn_or_tool_count_mismatch']),
              ...(quietOk ? [] : ['quiet_hours_gate_failed']),
              ...(budgetOk ? [] : ['budget_downgrade_to_digest_failed']),
              ...(briefing1Ok ? [] : ['briefing_delivery_or_digest_inclusion_failed']),
              ...(briefing2Ok ? [] : ['no_change_briefing_not_silent']),
            ],
        checks: {
          quietDecision: quietEntry?.decision ?? null,
          quietReason: quietEntry?.reason ?? null,
          alert1Decision: alert1Entry?.decision ?? null,
          alert1HourUsed: prefsAfterAlert1.usage.hourUsed,
          alert2Decision: alert2Entry?.decision ?? null,
          alert2Reason: alert2Entry?.reason ?? null,
          briefing1Outcome: briefing1.outcome,
          briefing1DigestCount: briefing1.digestItemCount,
          briefing2Outcome: briefing2.outcome,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        completed: passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

export const personalAgentScenarios: readonly HarnessScenario[] = [
  m2BackgroundTaskLedger,
  m3ProvenanceCandidateIsolation,
  m4RoutineEventSilentBounded,
  m5TypedMemoryLifecycleIsolation,
  m6ProactivityGateAndBriefing,
  m8ConnectorDiscoveryEventsBriefing,
  ...m9ContextScenarios,
  ...m10CodemodeScenarios,
];
