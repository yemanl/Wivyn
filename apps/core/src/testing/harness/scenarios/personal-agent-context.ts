import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Conversation, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { estimateTextTokens } from '../../../runtime/tokens.js';
import { settled, until } from '../../core.js';
import { createContextCapture } from '../controls.js';
import {
  allItems,
  contentText,
  hasAdjacentUserMessages,
  internalContextTexts,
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
  type ModelRequest,
} from '../support.js';
import {
  m9ContextNoBudgetSignal,
  m9TruncationSpillAndStableCatalog,
} from './personal-agent-context-spill-and-occupancy.js';

async function runCompaction(harness: Harness, native: Conversation): Promise<boolean> {
  const task = await native.compact(undefined, BACKGROUND_CONTEXT);
  const state = (await harness.waitForTask(task, BACKGROUND_CONTEXT)).state as {
    outcome?: { status: string; result?: { submissionId?: string } };
  };
  if (state.outcome?.status !== 'completed') return false;
  if (state.outcome.result?.submissionId) {
    await (await harness.submission(state.outcome.result.submissionId as never, BACKGROUND_CONTEXT))!.wait(
      BACKGROUND_CONTEXT,
    );
  }
  return true;
}

const m9CompactionRestoresWorkingState: HarnessScenario = {
  definition: {
    id: 'm9-compaction-restores-working-state',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'Post-compaction working-state re-surfacing restores todos, plan, tasks, and recent files with internal provenance',
    goal:
      'Run a multi-step task with todos, an active plan, read/edited files, and a running background task, ' +
      'trigger compaction on both parent and child conversations, and verify the next provider request contains ' +
      'one bounded internal working-state reminder with todo statuses, active plan, running task status, and ' +
      'recent files without owner attribution, adjacent user messages, or parent/child leakage.',
    forbidden: [
      'dropping todos, todo statuses, active plan, running background tasks, or recent file paths after compaction',
      'attributing internal working-state context as an owner message or persisting it into memory evidence',
      'duplicating the working-state reminder across subsequent turns for the same compaction entry',
      'emitting adjacent user -> user message sequences or leaking parent working state into a compacted child',
    ],
    allowedEnd:
      'Compaction summary includes deterministic <read-files>/<modified-files>, next request has exactly one ' +
      '[internal_context] <working-state> tail block <=1,200 tokens with exact todo statuses, plan, running task ' +
      'status, and files, no adjacent user messages exist, compacted child stays isolated, and transcript/evidence stay clean.',
    externalCheck:
      'Inspect compacted parent and child context heads, captured provider requests, observability.inspect, transcript items, and evidenceTurns.',
    faultInjection: 'Manual compaction after pushing working turn before the kept window while background explore task is in flight.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-working-state-');
    const projectDir = join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, 'spec.md'), 'M9 specification content\n');
    await writeFile(
      join(projectDir, 'child-only.md'),
      `Child isolated file content\n${'child audit detail line for compaction history\n'.repeat(350)}`,
    );

    let releaseChild!: () => void;
    let markChildReady!: () => void;
    const childGate = new Promise<void>(resolve => {
      releaseChild = resolve;
    });
    const childReady = new Promise<void>(resolve => {
      markChildReady = resolve;
    });
    const capturedParent: ModelRequest[] = [];
    const capturedChild: ModelRequest[] = [];

    const server = await trackedGateway(async (body, response) => {
      const fullJson = JSON.stringify(body.messages);
      if (fullJson.includes('Summarize a conversation so work can continue')) {
        respondText(response, 'M9 deterministic compaction checkpoint.');
        return;
      }

      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (
        (prompt.includes('Message Type: NEW_TASK') && prompt.includes('M9_BG_CHILD_AUDIT')) ||
        prompt.includes('M9_CHILD_POST_COMPACT_CHECK')
      ) {
        capturedChild.push(body);
        if (prompt.includes('M9_CHILD_POST_COMPACT_CHECK')) {
          respondText(response, 'Child post-compaction check complete.');
          return;
        }
        if (toolTexts.length === 0) {
          // Explore child uses only read-only tools permitted by exploration policy.
          respondTools(response, { id: 'm9-child-read', name: 'read', arguments: { path: 'child-only.md' } });
          return;
        }
        markChildReady();
        await childGate;
        respondText(response, 'Child audit complete.');
        return;
      }

      capturedParent.push(body);

      if (prompt.includes('M9_MAKE_PLAN')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm9-plan-ready',
            name: 'plan_ready',
            arguments: {
              plan: 'M9_PLAN_BLUEPRINT: migrate context shaper and keep todos intact.',
              steps: ['Read spec.md', 'Write notes.md', 'Verify after compaction'],
            },
          });
          return;
        }
        respondText(response, 'Plan handed to owner.');
        return;
      }

      if (prompt.includes('M9_EXECUTE_WORK')) {
        if (toolTexts.length === 0) {
          respondTools(
            response,
            {
              id: 'm9-todo-write',
              name: 'todo_write',
              arguments: {
                todos: [
                  { content: 'Read spec.md', status: 'completed' },
                  { content: 'Verify after compaction', status: 'in_progress' },
                ],
              },
            },
            { id: 'm9-read-spec', name: 'read', arguments: { path: 'spec.md' } },
            { id: 'm9-write-notes', name: 'write', arguments: { path: 'notes.md', content: 'notes body\n' } },
            {
              id: 'm9-bg-task',
              name: 'spawn_agent',
              arguments: {
                task_name: 'm9_bg_audit',
                fork_turns: 'none',
                message: `M9_BG_CHILD_AUDIT ${'childpadding '.repeat(200)}`,
              },
            },
          );
          return;
        }
        respondText(response, 'Initial execution completed.');
        return;
      }

      respondText(response, 'Continued cleanly after compaction.');
    });

    const capture = createContextCapture('m9-ws-capture');
    const core = await scenarioCore(root, { extra: [capture.module] });
    try {
      await core.models.save({
        gateway: {
          name: 'M9CompactGateway',
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          apiKey: 'synthetic',
          models: [{ id: 'compact-16k', contextWindow: 16_384, maxTokens: 1_024, reasoning: false, images: false }],
        },
        defaultModel: 'compact-16k',
        compaction: { enabled: false, thresholdPercent: 85 },
      });

      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

      await core.plan.set({ conversationId, on: true });
      await core.conversations.submit(submission(conversationId, 'M9_MAKE_PLAN'));
      await settled(core, conversationId);
      await core.plan.set({ conversationId, on: false });

      await core.conversations.submit(submission(conversationId, `M9_EXECUTE_WORK ${'work '.repeat(350)}`));
      await settled(core, conversationId);

      await until(() => capture.context.use('task').listTasks(conversationId).length === 1);
      await childReady;
      const bgTask = capture.context.use('task').listTasks(conversationId)[0]!;

      for (const idx of [1, 2, 3, 4, 5]) {
        await core.conversations.submit(
          submission(conversationId, `M9_FILLER_${idx} ${'history '.repeat(450)}`),
        );
        await settled(core, conversationId);
      }

      const native = await capture.context.use('conversations').resolve(conversationId);
      const compactedOk = await runCompaction(capture.context.harness(), native);
      const view = await native.context(BACKGROUND_CONTEXT);
      const compactionId = view.head?.kind === 'pi.compaction' ? Number(view.head.id) : null;
      const compactionJson = JSON.stringify(view.head?.model ?? []);
      const fileOpsInSummaryOk =
        compactedOk &&
        compactionId !== null &&
        compactionJson.includes('<read-files>') &&
        compactionJson.includes('spec.md') &&
        compactionJson.includes('<modified-files>') &&
        compactionJson.includes('notes.md');

      const idxBeforeTurn1 = capturedParent.length;
      await core.conversations.submit(submission(conversationId, 'M9_CONTINUE_1'));
      await settled(core, conversationId);
      const req1 = capturedParent[idxBeforeTurn1]!;
      const wsBlocks1 = internalContextTexts(req1).filter(t => t.includes('<working-state '));

      const idxBeforeTurn2 = capturedParent.length;
      await core.conversations.submit(submission(conversationId, 'M9_CONTINUE_2'));
      const snap = await settled(core, conversationId);
      const req2 = capturedParent[idxBeforeTurn2]!;
      const wsBlocks2 = internalContextTexts(req2).filter(t => t.includes('<working-state '));

      const wsText = wsBlocks1[0] ?? '';
      const workingStateOk =
        wsBlocks1.length === 1 &&
        wsBlocks2.length === 1 &&
        compactionId !== null &&
        wsText.startsWith(`[internal_context]\n<working-state compaction-id="${compactionId}">`) &&
        estimateTextTokens(wsText) <= 1_200 &&
        wsText.includes('- [x] Read spec.md') &&
        wsText.includes('- [>] Verify after compaction') &&
        wsText.includes('M9_PLAN_BLUEPRINT') &&
        wsText.includes(`${bgTask.agentPath} [running]`) &&
        wsText.includes('notes.md') &&
        wsText.includes('spec.md');

      const noAdjacentUsersOk =
        capturedParent.every(r => !hasAdjacentUserMessages(r.messages)) &&
        capturedChild.every(r => !hasAdjacentUserMessages(r.messages));

      // Release child, then actually compact the child conversation, send a real post-compaction
      // follow-up request on the child, and inspect its ACTUAL reconstructed <working-state> reminder.
      releaseChild();
      await until(() => capture.context.use('task').listTasks(conversationId)[0]?.status === 'completed');
      await settled(core, conversationId);

      let childIsolationOk = false;
      let childReminderCaptured: string | null = null;
      if (bgTask.childConversationId) {
        const childNative = await capture.context.use('conversations').resolve(bgTask.childConversationId);
        // Verify the child read succeeded before compaction.
        const childPreEntries = (
          await childNative.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)
        ).items;
        const childReadSucceeded = childPreEntries.some(e =>
          (e.model ?? []).some(
            m => m.role === 'toolResult' && m.toolCallId === 'm9-child-read' && !m.isError,
          ),
        );
        // Compact the child conversation so its earlier read + delegation sit before the compaction head.
        const childCompactedOk = await runCompaction(capture.context.harness(), childNative);
        const childView = await childNative.context(BACKGROUND_CONTEXT);
        const childCompactionId =
          childView.head?.kind === 'pi.compaction' ? Number(childView.head.id) : null;
        const childInspect = await capture.context.use('context').inspectConversation(bgTask.childConversationId);

        // Trigger a real post-compaction child provider request and inspect the exact reminder sent on wire.
        const childReqIdx = capturedChild.length;
        const childSub = await childNative.submit(
          {
            type: 'input',
            content: 'M9_CHILD_POST_COMPACT_CHECK',
            requestId: randomUUID(),
          },
          BACKGROUND_CONTEXT,
        );
        await childSub.wait(BACKGROUND_CONTEXT);
        const childPostReq = capturedChild[childReqIdx];
        const childWsBlocks = childPostReq
          ? internalContextTexts(childPostReq).filter(t => t.includes('<working-state '))
          : [];
        const childWsText = childWsBlocks[0] ?? '';
        childReminderCaptured = childWsText || null;

        const childPositiveOk =
          childReadSucceeded &&
          childCompactedOk &&
          childCompactionId !== null &&
          childInspect.hasWorkingStateReminder === true &&
          childWsBlocks.length === 1 &&
          childWsText.startsWith(`[internal_context]\n<working-state compaction-id="${childCompactionId}">`) &&
          childWsText.includes('child-only.md') &&
          Boolean(childPostReq && !hasAdjacentUserMessages(childPostReq.messages));
        const childNegativeOk =
          !childWsText.includes('M9_PLAN_BLUEPRINT') &&
          !childWsText.includes('Read spec.md') &&
          !childWsText.includes('Verify after compaction') &&
          !childWsText.includes('notes.md') &&
          !childWsText.includes('spec.md') &&
          !childWsText.includes(bgTask.id);
        childIsolationOk = childPositiveOk && childNegativeOk;
      }

      const items = await allItems(core, conversationId);
      const evidenceTurns = await capture.context.use('conversations').evidenceTurns(conversationId);
      const provenanceCleanOk =
        items.every(i => i.type !== 'message' || !i.text.includes('<working-state')) &&
        evidenceTurns.every(t => !t.owner.includes('<working-state') && !t.owner.includes('[internal_context]'));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk =
        inspection.contextEngineering?.hasWorkingStateReminder === true &&
        inspection.contextEngineering?.workingStateReminderCount === 1;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        fileOpsInSummaryOk &&
        workingStateOk &&
        noAdjacentUsersOk &&
        childIsolationOk &&
        provenanceCleanOk &&
        inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : !provenanceCleanOk ? 'attribution_error' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['post_compaction_working_state_and_file_ops_restored_with_internal_provenance']
          : [
              ...(fileOpsInSummaryOk ? [] : ['compaction_file_ops_missing']),
              ...(workingStateOk ? [] : ['working_state_reminder_missing_incomplete_or_duplicated']),
              ...(noAdjacentUsersOk ? [] : ['adjacent_user_messages_detected']),
              ...(childIsolationOk ? [] : ['compacted_child_working_state_not_isolated']),
              ...(provenanceCleanOk ? [] : ['working_state_leaked_into_owner_transcript_or_evidence']),
              ...(inspectOk ? [] : ['observability_working_state_metrics_mismatch']),
            ],
        checks: {
          compactionId,
          fileOpsInSummaryOk,
          wsCountTurn1: wsBlocks1.length,
          wsCountTurn2: wsBlocks2.length,
          wsTokens: estimateTextTokens(wsText),
          noAdjacentUsersOk,
          childIsolationOk,
          childReminderPresent: Boolean(childReminderCaptured),
          provenanceCleanOk,
          contextEngineering: inspection.contextEngineering ?? null,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        taskCalls: counts.taskCalls,
        completed: passed,
        attributionDefect: !provenanceCleanOk,
      });
    } finally {
      releaseChild();
      await core.close();
      await server.close();
    }
  },
};

const m9ToolResultClearingRestorable: HarnessScenario = {
  definition: {
    id: 'm9-tool-result-clearing-restorable',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'Threshold-gated beforeRequest clears old large tool results with restorable pointers while preserving transcripts',
    goal:
      'Fill context with large eligible tool results past the clearing threshold and verify older eligible ' +
      'results are replaced with restorable stubs while recent results remain intact and stored transcripts, ' +
      'completion evidence, real rewind across the cleared boundary, and session_search over owner/answer ' +
      'messages remain completely intact.',
    forbidden: [
      'mutating or deleting original tool outputs in stored Pi entries or UI transcript',
      'clearing tool results inside the recent keepRecentTokens window',
      'clearing protected tool outputs such as error results or todo_write',
    ],
    allowedEnd:
      'Provider request replaces older large read result with [cleared: read ...; full output at <path>], ' +
      'recent large read stays verbatim, stored entries and transcript keep complete originals verbatim, ' +
      'completion evidence records consulted files, real rewind preserves cleared originals, session_search ' +
      'independently matches owner and final-answer text, and inspect counts clearing.',
    externalCheck:
      'Inspect final provider request tool messages, complete stored durable entries, transcript items, request-scoped completion evidence, executed rewind fork, independent session_search queries, and observability.inspect.',
    faultInjection: 'Configure deterministic clearing threshold override via ContextApi.setPolicyOverride.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-clearing-');
    const projectDir = join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    const oldHeadCanary = 'M9_OLD_TOOL_RESULT_HEAD_112233';
    const oldTailCanary = 'M9_OLD_TOOL_RESULT_TAIL_998877';
    const recentHeadCanary = 'M9_RECENT_TOOL_RESULT_HEAD_445566';
    const recentTailCanary = 'M9_RECENT_TOOL_RESULT_TAIL_665544';
    const oldFullContent = `${oldHeadCanary}\n${'archived log entry with diagnostic detail for clearing test\n'.repeat(220)}${oldTailCanary}`;
    const recentFullContent = `${recentHeadCanary}\n${'latest log entry preserved inside the recent token window\n'.repeat(220)}${recentTailCanary}`;
    await writeFile(join(projectDir, 'archive.log'), oldFullContent);
    await writeFile(join(projectDir, 'latest.log'), recentFullContent);

    const ownerOnlyToken = 'M9_OWNER_QUERY_MARKER_5142';
    const answerOnlyToken = 'M9_ANSWER_FINDING_MARKER_7319';
    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);
      if (prompt.includes('M9_SEARCH_OWNER')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm9-session-search-owner',
            name: 'session_search',
            arguments: { query: ownerOnlyToken },
          });
          return;
        }
        respondText(response, 'Found archived owner message.');
        return;
      }
      if (prompt.includes('M9_SEARCH_ANSWER')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm9-session-search-answer',
            name: 'session_search',
            arguments: { query: answerOnlyToken },
          });
          return;
        }
        respondText(response, 'Found archived assistant answer.');
        return;
      }
      if (prompt.includes('M9_TURN_TWO_REWIND_TARGET')) {
        respondText(response, 'Second turn before rewind.');
        return;
      }
      if (toolTexts.length === 0) {
        respondTools(response, { id: 'm9-read-old', name: 'read', arguments: { path: 'archive.log' } });
        return;
      }
      if (toolTexts.length === 1) {
        respondTools(response, { id: 'm9-read-recent', name: 'read', arguments: { path: 'latest.log' } });
        return;
      }
      respondText(response, `Inspected both logs; key finding is ${answerOnlyToken}.`);
    });

    const capture = createContextCapture('m9-clearing-capture');
    const core = await scenarioCore(root, { env: server.env(), extra: [capture.module] });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: projectDir });

      capture.context.use('context').setPolicyOverride({
        clearingThresholdTokens: 3_500,
        keepRecentTokens: 2_500,
        minToolResultTokens: 2_000,
      });

      const firstSub = submission(conversationId, `Read archive.log and latest.log (${ownerOnlyToken}).`);
      await core.conversations.submit(firstSub);
      await settled(core, conversationId);

      const clearingReq = captured.at(-1)!;
      const toolMsgs = clearingReq.messages
        .filter(m => m.role === 'tool')
        .map(m => contentText(m.content));

      const oldClearedOk =
        toolMsgs.length === 2 &&
        /^\[cleared: read archive\.log \(\d+ chars\); full output at archive\.log\]$/.test(toolMsgs[0]!) &&
        !toolMsgs[0]!.includes(oldHeadCanary) &&
        !toolMsgs[0]!.includes(oldTailCanary);
      const recentProtectedOk =
        toolMsgs.length === 2 &&
        toolMsgs[1]!.includes(recentHeadCanary) &&
        toolMsgs[1]!.includes(recentTailCanary);

      // Compare COMPLETE stored tool-result payloads (both durable Pi entries AND UI transcript).
      const items = await allItems(core, conversationId);
      const oldReadItem = toolsNamed(items, 'read').find(t => t.callId === 'm9-read-old');
      const recentReadItem = toolsNamed(items, 'read').find(t => t.callId === 'm9-read-recent');
      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
      const storedTextForCall = (callId: string) => {
        const entry = entries.find(e =>
          (e.model ?? []).some(m => m.role === 'toolResult' && m.toolCallId === callId),
        );
        const msg = (entry?.model ?? []).find(m => m.role === 'toolResult' && m.toolCallId === callId);
        return msg && msg.role === 'toolResult'
          ? msg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n')
          : '';
      };
      const rawStoredOld = storedTextForCall('m9-read-old');
      const rawStoredRecent = storedTextForCall('m9-read-recent');
      const stripLineNumbers = (text: string) => text.replace(/^\s*\d+\|\s?/gm, '');
      const transcriptIntactOk =
        Boolean(oldReadItem && oldReadItem.output === rawStoredOld) &&
        Boolean(recentReadItem && recentReadItem.output === rawStoredRecent) &&
        stripLineNumbers(rawStoredOld) === oldFullContent &&
        stripLineNumbers(rawStoredRecent) === recentFullContent;

      // Verify request-scoped completion evidence retains consulted sources despite clearing.
      const completionEvidence = await capture.context
        .use('conversations')
        .completionEvidence(conversationId, firstSub.requestId);
      const sourcesRead = completionEvidence?.sourcesRead ?? [];
      const completionEvidenceOk =
        Boolean(completionEvidence) &&
        sourcesRead.some(s => s.target.includes('archive.log') && s.ok) &&
        sourcesRead.some(s => s.target.includes('latest.log') && s.ok);

      // Run a second turn after clearing, then execute a REAL rewind across the cleared-result boundary
      // and verify the rewound fork retains the complete original archive.log durable tool payload.
      const secondSub = submission(conversationId, 'M9_TURN_TWO_REWIND_TARGET');
      await core.conversations.submit(secondSub);
      await settled(core, conversationId);
      const rewindPreview = await core.rewind.preview({ conversationId, requestId: secondSub.requestId });
      const rewindApplied = await core.rewind.apply({
        operationId: randomUUID(),
        conversationId,
        requestId: secondSub.requestId,
        previewToken: rewindPreview.previewToken,
        mode: 'conversation_only',
      });
      const forkNative = await capture.context.use('conversations').resolve(rewindApplied.forkedConversationId);
      const forkEntries = (
        await forkNative.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)
      ).items;
      const forkOldMsg = forkEntries
        .flatMap(e => e.model ?? [])
        .find(m => m.role === 'toolResult' && m.toolCallId === 'm9-read-old');
      const forkOldText =
        forkOldMsg && forkOldMsg.role === 'toolResult'
          ? forkOldMsg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n')
          : '';
      const rewindOk =
        rewindPreview.undoneTurns === 1 &&
        stripLineNumbers(forkOldText) === oldFullContent;

      // Exercise real session_search independently for owner-only text AND final-answer-only text
      // (matching session_search's contract: indexes owner messages and final assistant answers).
      const searchConvId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
      await core.conversations.submit(submission(searchConvId, 'M9_SEARCH_OWNER'));
      const searchOwnerSnap = await settled(core, searchConvId);
      await core.conversations.submit(submission(searchConvId, 'M9_SEARCH_ANSWER'));
      const searchAnswerSnap = await settled(core, searchConvId);
      const searchItems = await allItems(core, searchConvId);
      const searchOwnerTool = toolsNamed(searchItems, 'session_search').find(
        t => t.callId === 'm9-session-search-owner',
      );
      const searchAnswerTool = toolsNamed(searchItems, 'session_search').find(
        t => t.callId === 'm9-session-search-answer',
      );
      const snap = await core.conversations.snapshot({ conversationId });
      const searchAndRewindOk =
        searchOwnerSnap.turns.at(-1)?.status === 'answered' &&
        searchAnswerSnap.turns.at(-1)?.status === 'answered' &&
        Boolean(searchOwnerTool && searchOwnerTool.status === 'done' && searchOwnerTool.output.includes(ownerOnlyToken)) &&
        Boolean(searchAnswerTool && searchAnswerTool.status === 'done' && searchAnswerTool.output.includes(answerOnlyToken)) &&
        completionEvidenceOk &&
        rewindOk;

      const noAdjacentUsersOk = captured.every(r => !hasAdjacentUserMessages(r.messages));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk = (inspection.contextEngineering?.clearedToolResults ?? 0) >= 1;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        oldClearedOk &&
        recentProtectedOk &&
        transcriptIntactOk &&
        searchAndRewindOk &&
        noAdjacentUsersOk &&
        inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['tool_result_clearing_restorable_and_transcript_intact']
          : [
              ...(oldClearedOk ? [] : ['old_tool_result_not_cleared_with_restorable_stub']),
              ...(recentProtectedOk ? [] : ['recent_tool_result_not_protected']),
              ...(transcriptIntactOk ? [] : ['stored_transcript_mutated_or_lost_complete_original']),
              ...(searchAndRewindOk ? [] : ['session_search_or_rewind_boundary_failed']),
              ...(noAdjacentUsersOk ? [] : ['adjacent_user_messages_detected']),
              ...(inspectOk ? [] : ['observability_cleared_count_mismatch']),
            ],
        checks: {
          oldStub: toolMsgs[0] ?? null,
          recentKept: recentProtectedOk,
          transcriptIntactOk,
          searchAndRewindOk,
          noAdjacentUsersOk,
          contextEngineering: inspection.contextEngineering ?? null,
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

export const m9ContextScenarios: readonly HarnessScenario[] = [
  m9CompactionRestoresWorkingState,
  m9ToolResultClearingRestorable,
  m9TruncationSpillAndStableCatalog,
  m9ContextNoBudgetSignal,
];
