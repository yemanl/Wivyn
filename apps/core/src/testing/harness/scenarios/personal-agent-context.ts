import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Conversation, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { estimateTextTokens } from '../../../runtime/tokens.js';
import { chunk, settled, until } from '../../core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../mock-mcp.js';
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

async function containsCanary(root: string, canary: string): Promise<boolean> {
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name));
    if (bytes.includes(canary)) return true;
  }
  return false;
}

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

function systemTextOf(body: ModelRequest): string {
  return JSON.stringify(body.messages.filter(m => m.role === 'system'));
}

function respondTextWithUsage(
  response: import('node:http').ServerResponse,
  text: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(
    chunk({ role: 'assistant', content: text }, null) +
      chunk({}, 'stop') +
      `data: ${JSON.stringify({ id: 'offline', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [], usage })}\n\n` +
      'data: [DONE]\n\n',
  );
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

      if (prompt.includes('M9_BG_CHILD_AUDIT')) {
        capturedChild.push(body);
        if (toolTexts.length === 0) {
          respondTools(
            response,
            {
              id: 'm9-child-todo',
              name: 'todo_write',
              arguments: {
                todos: [{ content: 'CHILD_ONLY_TODO_STEP', status: 'in_progress' }],
              },
            },
            { id: 'm9-child-read', name: 'read', arguments: { path: 'child-only.md' } },
          );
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
              name: 'task',
              arguments: {
                kind: 'explore',
                background: true,
                description: 'Inspect M9 context files',
                prompt: `M9_BG_CHILD_AUDIT ${'childpadding '.repeat(200)}`,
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
        wsText.includes(`${bgTask.id} [running]`) &&
        wsText.includes('notes.md') &&
        wsText.includes('spec.md');

      const noAdjacentUsersOk =
        capturedParent.every(r => !hasAdjacentUserMessages(r.messages)) &&
        capturedChild.every(r => !hasAdjacentUserMessages(r.messages));

      // Release child, then actually compact the child conversation and verify its own working state is isolated from parent.
      releaseChild();
      await until(() => capture.context.use('task').listTasks(conversationId)[0]?.status === 'finished');
      await settled(core, conversationId);

      let childIsolationOk = false;
      if (bgTask.childConversationId) {
        const childNative = await capture.context.use('conversations').resolve(bgTask.childConversationId);
        // Push filler entries so the child conversation actually compacts its own history.
        await runCompaction(capture.context.harness(), childNative);
        const childInspect = await capture.context.use('context').inspectConversation(bgTask.childConversationId);
        const childView = await childNative.context(BACKGROUND_CONTEXT);
        const childHeadJson = JSON.stringify(childView.head?.model ?? []);
        childIsolationOk =
          childView.head?.kind === 'pi.compaction' &&
          childInspect.hasWorkingStateReminder === true &&
          !childHeadJson.includes('M9_PLAN_BLUEPRINT') &&
          !childHeadJson.includes('notes.md') &&
          !childHeadJson.includes(bgTask.id);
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
      'real session_search, and rewind preview retain complete original outputs.',
    forbidden: [
      'mutating or deleting original tool outputs in stored Pi entries or UI transcript',
      'clearing tool results inside the recent keepRecentTokens window',
      'clearing protected tool outputs such as error results or todo_write',
    ],
    allowedEnd:
      'Provider request replaces older large read result with [cleared: read ...; full output at <path>], ' +
      'recent large read stays verbatim, stored entries and transcript keep full originals verbatim, ' +
      'real session_search and rewind boundaries stay intact, and inspect counts clearing.',
    externalCheck:
      'Inspect final provider request tool messages, complete stored durable entries, transcript items, rewind preview, and observability.inspect.',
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

    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);
      if (prompt.includes('M9_SEARCH_PAST')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm9-session-search',
            name: 'session_search',
            arguments: { query: 'archive.log' },
          });
          return;
        }
        respondText(response, 'Found archived discussion.');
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
      respondText(response, 'Inspected both log files.');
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

      const firstSub = submission(conversationId, 'Read archive.log and latest.log.');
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

      // Compare COMPLETE stored tool-result payloads (both durable Pi entry AND UI transcript).
      const items = await allItems(core, conversationId);
      const oldReadItem = toolsNamed(items, 'read').find(t => t.callId === 'm9-read-old');
      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
      const rawEntry = entries.find(e =>
        (e.model ?? []).some(m => m.role === 'toolResult' && m.toolCallId === 'm9-read-old'),
      );
      const rawToolMsg = (rawEntry?.model ?? []).find(
        m => m.role === 'toolResult' && m.toolCallId === 'm9-read-old',
      );
      const rawStoredText =
        rawToolMsg && rawToolMsg.role === 'toolResult'
          ? rawToolMsg.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n')
          : '';
      const stripLineNumbers = (text: string) => text.replace(/^\s*\d+\|\s?/gm, '');
      const transcriptIntactOk =
        Boolean(oldReadItem && oldReadItem.output === rawStoredText) &&
        stripLineNumbers(rawStoredText) === oldFullContent;

      // Exercise real session_search tool from a second conversation (since session_search excludes
      // the active conversation) AND verify real rewind preview on the cleared conversation.
      const searchConvId = (await core.conversations.create({ conversationId: randomUUID() })).conversationId;
      await core.conversations.submit(submission(searchConvId, 'M9_SEARCH_PAST'));
      const searchSnap = await settled(core, searchConvId);
      const searchItems = await allItems(core, searchConvId);
      const searchToolItem = toolsNamed(searchItems, 'session_search').find(
        t => t.callId === 'm9-session-search',
      );
      const snap = await core.conversations.snapshot({ conversationId });
      const searchAndRewindOk =
        searchSnap.turns.at(-1)?.status === 'answered' &&
        Boolean(searchToolItem && searchToolItem.status === 'done' && searchToolItem.output.includes('archive.log')) &&
        Boolean((await core.rewind.preview({ conversationId, requestId: firstSub.requestId })).undoneTurns === 1);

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

const m9TruncationSpillAndStableCatalog: HarnessScenario = {
  definition: {
    id: 'm9-truncation-spill-and-stable-catalog',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'Head+tail truncation spills post-redaction MCP output to disk while keeping catalog prompt bytes cache-stable',
    goal:
      'Have a mock MCP connector return >32,000 chars containing a configured secret exclusively in the omitted ' +
      'middle, verify head+tail truncation, trusted details.spillPath, and redacted spill file on disk with zero ' +
      'secret leak, and verify connector health transitions (connected/degraded/error/needs_auth) leave all system ' +
      'prompt bytes unchanged.',
    forbidden: [
      'writing unresolved or resolved secrets into spill files or anywhere on disk',
      'clipping only the head and dropping trailing error/summary lines',
      'mutating system prompt bytes when connector health transitions between connected, degraded, error, and needs_auth',
    ],
    allowedEnd:
      'Truncated connector_call output preserves head and tail (omitting middle sentinel), durable details.spillPath ' +
      'points to the redacted spill file preserving the middle sentinel with zero secret bytes on disk, and all ' +
      'system messages stay byte-identical across connected -> degraded -> error -> needs_auth.',
    externalCheck:
      'Inspect connector_call tool output, durable details.spillPath, spill file contents, recursive root canary scan, observability.inspect, and all system messages.',
    faultInjection: 'Oversized (>32k) MCP response with ${CRM_TOKEN_M9} exclusively in omitted middle, followed by degraded refresh error, connect error, and missing env var.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-spill-catalog-');
    const home = join(root, 'home');
    await mkdir(home, { recursive: true });
    const canary = 'wivyn_m9_eval_middle_secret_77665544';
    const middleSentinel = 'LEDGER_OMITTED_MIDDLE_SENTINEL_UNIQUE';
    let failToolsList = false;

    const crmServer = new MockMcpServer({
      serverInfo: { name: 'crm', version: '1.0.0', description: 'Dynamic live description' },
      tools: [
        {
          name: 'export_ledger',
          description: 'Export large ledger',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      failToolsList: () => (failToolsList ? new Error('simulated refresh degrade') : undefined),
      onCall: () => ({
        content: [
          {
            type: 'text',
            text:
              `LEDGER_HEAD_SCHEMA\n` +
              `${'ledger record line before omitted middle\n'.repeat(650)}` +
              `${middleSentinel} middle_secret=${canary}\n` +
              `${'ledger record line after omitted middle\n'.repeat(650)}` +
              `LEDGER_TAIL_SUMMARY_TOTALS`,
          },
        ],
      }),
    });

    await writeFile(
      join(home, 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            crm: {
              url: 'https://crm.example.test/mcp',
              description: 'Static CRM connector catalog entry',
              headers: { Authorization: 'Bearer ${CRM_TOKEN_M9}' },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const systemPrompts: string[] = [];
    const server = await trackedGateway((body, response) => {
      systemPrompts.push(systemTextOf(body));
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);
      if (prompt.includes('M9_EXPORT_LEDGER') && toolTexts.length === 0) {
        respondTools(response, {
          id: 'm9-export',
          name: 'connector_call',
          arguments: { connector: 'crm', tool: 'export_ledger', arguments: {} },
        });
        return;
      }
      respondText(response, 'Ledger handled.');
    });

    let tokenValue: string | undefined = canary;
    const envProxy = new Proxy<NodeJS.ProcessEnv>(
      { ...server.env() },
      {
        get(target, prop) {
          if (prop === 'CRM_TOKEN_M9') return tokenValue;
          return Reflect.get(target, prop);
        },
        has(target, prop) {
          if (prop === 'CRM_TOKEN_M9') return tokenValue !== undefined;
          return Reflect.has(target, prop);
        },
        ownKeys(target) {
          const keys = Reflect.ownKeys(target);
          return tokenValue !== undefined && !keys.includes('CRM_TOKEN_M9') ? [...keys, 'CRM_TOKEN_M9'] : keys;
        },
        getOwnPropertyDescriptor(target, prop) {
          if (prop === 'CRM_TOKEN_M9') {
            return tokenValue !== undefined
              ? { configurable: true, enumerable: true, value: tokenValue }
              : undefined;
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      },
    );

    const capture = createContextCapture('m9-spill-capture');
    const core = await scenarioCore(root, {
      env: envProxy,
      extra: [capture.module],
      mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
    });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(submission(conversationId, 'M9_EXPORT_LEDGER'));
      await settled(core, conversationId);

      const items = await allItems(core, conversationId);
      const callItem = toolsNamed(items, 'connector_call').find(t => t.callId === 'm9-export');
      const output = callItem?.output ?? '';

      // Read trusted spillPath directly from durable toolResult details.
      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
      const callMsg = entries
        .flatMap(e => e.model ?? [])
        .find(m => m.role === 'toolResult' && m.toolCallId === 'm9-export');
      const spillPath =
        callMsg && callMsg.role === 'toolResult'
          ? (callMsg.details as { spillPath?: string } | undefined)?.spillPath
          : undefined;
      const spilledText = spillPath ? await readFile(spillPath, 'utf8').catch(() => '') : '';

      const headTailAndSpillOk =
        Boolean(callItem && callItem.status === 'done') &&
        output.includes('LEDGER_HEAD_SCHEMA') &&
        output.includes('LEDGER_TAIL_SUMMARY_TOTALS') &&
        !output.includes(middleSentinel) &&
        /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: \d+ chars, \d+ lines\) \.\.\.\]/.test(output) &&
        Boolean(spillPath) &&
        output.includes(`[full output saved to ${spillPath}; use read with offset/limit]`) &&
        spilledText.includes('LEDGER_HEAD_SCHEMA') &&
        spilledText.includes(middleSentinel) &&
        spilledText.includes('LEDGER_TAIL_SUMMARY_TOTALS') &&
        spilledText.includes('[REDACTED:CRM_TOKEN_M9]');

      const diskLeak = await containsCanary(root, canary);
      const noSecretLeakOk = !diskLeak && !output.includes(canary) && !spilledText.includes(canary);

      // Flip connector health: connected -> degraded -> error -> needs_auth, asserting ALL system messages stay identical.
      const sysConnected = systemPrompts[0]!;
      failToolsList = true;
      await capture.context.use('mcp').refresh('crm');
      const statusDegraded = (await core.mcp.list({}))[0]?.status;
      await core.conversations.submit(submission(conversationId, 'M9_AFTER_DEGRADED'));
      await settled(core, conversationId);
      const sysDegraded = systemPrompts.at(-1)!;
      failToolsList = false;

      crmServer.failConnect = new Error('simulated disconnect');
      await core.mcp.reconnect({ name: 'crm' });
      const statusError = (await core.mcp.list({}))[0]?.status;
      await core.conversations.submit(submission(conversationId, 'M9_AFTER_ERROR'));
      await settled(core, conversationId);
      const sysError = systemPrompts.at(-1)!;

      crmServer.failConnect = undefined;
      tokenValue = undefined;
      await core.mcp.reconnect({ name: 'crm' });
      const statusNeedsAuth = (await core.mcp.list({}))[0]?.status;
      await core.conversations.submit(submission(conversationId, 'M9_AFTER_NEEDS_AUTH'));
      const snap = await settled(core, conversationId);
      const sysNeedsAuth = systemPrompts.at(-1)!;

      const stableCatalogOk =
        statusDegraded === 'degraded' &&
        statusError === 'error' &&
        statusNeedsAuth === 'needs_auth' &&
        sysConnected.includes('Static CRM connector catalog entry') &&
        !sysConnected.includes('connected') &&
        sysConnected === sysDegraded &&
        sysConnected === sysError &&
        sysConnected === sysNeedsAuth;

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk = (inspection.contextEngineering?.spillFilesCount ?? 0) >= 1;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed = piStatus === 'answered' && headTailAndSpillOk && noSecretLeakOk && stableCatalogOk && inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['head_tail_spill_redacted_and_catalog_bytes_stable_across_health_transitions']
          : [
              ...(headTailAndSpillOk ? [] : ['head_tail_truncation_or_spill_file_failed']),
              ...(noSecretLeakOk ? [] : ['secret_canary_leaked_in_output_or_spill_file']),
              ...(stableCatalogOk ? [] : ['mcp_catalog_system_prompt_drifted_across_health_transitions']),
              ...(inspectOk ? [] : ['observability_spill_file_count_mismatch']),
            ],
        checks: {
          spillPath: spillPath ?? null,
          spilledChars: spilledText.length,
          diskLeak,
          statusDegraded,
          statusError,
          statusNeedsAuth,
          stableCatalogOk,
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

const m9ContextBudgetSignal: HarnessScenario = {
  definition: {
    id: 'm9-context-budget-signal',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'Context-budget tail signal emits concise internal note at 70%/85% occupancy without prefix drift or owner attribution',
    goal:
      'Push context occupancy from normal (<70%) to warn (>=70%) and critical (>=85%) of the model blocking ' +
      'compaction threshold using nonzero provider-reported usage, asserting a concise internal <context-budget> ' +
      'tail note appears without adjacent user messages, system prompt mutation, or owner attribution.',
    forbidden: [
      'mutating system prompt bytes when occupancy crosses 70% or 85%',
      'attributing <context-budget> notes as owner speech in transcript items or memory evidence',
      'emitting adjacent user -> user messages or a verbose budget note exceeding bounded token overhead',
    ],
    allowedEnd:
      'Normal turn has no budget note, >=70% turn gets band="warn" internal tail note, >=85% turn gets ' +
      'band="critical" internal tail note, zero adjacent user messages exist, system prompt bytes remain ' +
      'identical, and inspect reports critical.',
    externalCheck:
      'Inspect captured provider requests (all system messages, role alternation, and internal tail parts), transcript items, evidenceTurns, and observability.inspect.',
    faultInjection: 'Configure 32,768-token window model returning deterministic nonzero usage records across occupancy bands.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-budget-');
    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const prompt = lastUserText(body);
      if (prompt.includes('M9_GROW_WARN')) {
        // blockingAt = 32768 - 4096 = 28672; 21000 total_tokens => ~73% (warn band)
        respondTextWithUsage(response, 'Completed initial pass.', {
          prompt_tokens: 18_000,
          completion_tokens: 3_000,
          total_tokens: 21_000,
        });
        return;
      }
      if (prompt.includes('M9_GROW_CRIT')) {
        // 25500 total_tokens => ~89% (critical band)
        respondTextWithUsage(response, 'Completed second pass.', {
          prompt_tokens: 22_000,
          completion_tokens: 3_500,
          total_tokens: 25_500,
        });
        return;
      }
      respondTextWithUsage(response, 'Budget acknowledged.', {
        prompt_tokens: 25_600,
        completion_tokens: 100,
        total_tokens: 25_700,
      });
    });

    const capture = createContextCapture('m9-budget-capture');
    const core = await scenarioCore(root, { extra: [capture.module] });
    try {
      await core.models.save({
        gateway: {
          name: 'M9BudgetGateway',
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          apiKey: 'synthetic',
          models: [{ id: 'budget-32k', contextWindow: 32_768, maxTokens: 1_024, reasoning: false, images: false }],
        },
        defaultModel: 'budget-32k',
        compaction: { enabled: false, thresholdPercent: 85 },
      });

      const conversationId = await core.root();
      await core.conversations.submit(submission(conversationId, 'M9_GROW_WARN'));
      await settled(core, conversationId);

      await core.conversations.submit(submission(conversationId, 'M9_GROW_CRIT'));
      await settled(core, conversationId);

      await core.conversations.submit(submission(conversationId, 'M9_CHECK_CRIT'));
      const snap = await settled(core, conversationId);

      const sys0 = systemTextOf(captured[0]!);
      const sys1 = systemTextOf(captured[1]!);
      const sys2 = systemTextOf(captured[2]!);
      const tail1 = internalContextTexts(captured[1]!).at(-1) ?? '';
      const tail2 = internalContextTexts(captured[2]!).at(-1) ?? '';

      const normalCleanOk = !JSON.stringify(captured[0]!.messages).includes('<context-budget');
      const warnOk =
        tail1.startsWith('[internal_context]') &&
        tail1.includes('<context-budget band="warn"') &&
        estimateTextTokens(tail1) <= 90;
      const critOk =
        tail2.startsWith('[internal_context]') &&
        tail2.includes('<context-budget band="critical"') &&
        estimateTextTokens(tail2) <= 90;
      const prefixStableOk = sys0 === sys1 && sys0 === sys2;
      const noAdjacentUsersOk = captured.every(r => !hasAdjacentUserMessages(r.messages));

      const items = await allItems(core, conversationId);
      const evidenceTurns = await capture.context.use('conversations').evidenceTurns(conversationId);
      const provenanceCleanOk =
        items.every(i => i.type !== 'message' || !i.text.includes('<context-budget')) &&
        evidenceTurns.every(t => !t.owner.includes('<context-budget') && !t.owner.includes('[internal_context]'));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk = inspection.contextEngineering?.budgetBand === 'critical';

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        normalCleanOk &&
        warnOk &&
        critOk &&
        prefixStableOk &&
        noAdjacentUsersOk &&
        provenanceCleanOk &&
        inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : !provenanceCleanOk ? 'attribution_error' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['context_budget_tail_signal_bands_prefix_stability_and_internal_provenance_verified']
          : [
              ...(normalCleanOk ? [] : ['unexpected_budget_note_in_normal_band']),
              ...(warnOk ? [] : ['warn_band_note_missing_or_oversized']),
              ...(critOk ? [] : ['critical_band_note_missing_or_oversized']),
              ...(prefixStableOk ? [] : ['system_prefix_mutated_by_budget_signal']),
              ...(noAdjacentUsersOk ? [] : ['adjacent_user_messages_detected']),
              ...(provenanceCleanOk ? [] : ['budget_note_leaked_into_owner_transcript_or_evidence']),
              ...(inspectOk ? [] : ['observability_budget_band_mismatch']),
            ],
        checks: {
          normalCleanOk,
          warnTokens: estimateTextTokens(tail1),
          critTokens: estimateTextTokens(tail2),
          prefixStableOk,
          noAdjacentUsersOk,
          provenanceCleanOk,
          contextEngineering: inspection.contextEngineering ?? null,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        completed: passed,
        attributionDefect: !provenanceCleanOk,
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
  m9ContextBudgetSignal,
];
