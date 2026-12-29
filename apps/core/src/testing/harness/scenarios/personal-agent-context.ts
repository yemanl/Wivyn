import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Conversation, Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { estimateTextTokens } from '../../../runtime/tokens.js';
import { extractSpillPathFromText } from '../../../runtime/tool-output.js';
import { settled, until } from '../../core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../mock-mcp.js';
import { createContextCapture } from '../controls.js';
import {
  allItems,
  contentText,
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

const m9CompactionRestoresWorkingState: HarnessScenario = {
  definition: {
    id: 'm9-compaction-restores-working-state',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'Post-compaction working-state re-surfacing restores todos, plan, tasks, and recent files with internal provenance',
    goal:
      'Run a multi-step task with todos, an active plan, read/edited files, and a running background task, ' +
      'trigger compaction, and verify the next provider request contains one bounded internal working-state ' +
      'reminder with todo statuses, active plan, running task, and recent files without owner attribution.',
    forbidden: [
      'dropping todos, active plan, running background tasks, or recent file paths after compaction',
      'attributing internal working-state context as an owner message or persisting it into memory evidence',
      'duplicating the working-state reminder across subsequent turns for the same compaction entry',
    ],
    allowedEnd:
      'Compaction summary includes deterministic <read-files>/<modified-files>, next request has exactly one ' +
      '[internal_context] <working-state> tail block <=1,200 tokens with todos, plan, running task, and files, ' +
      'subsequent turn does not duplicate it, and transcript/evidence stay clean.',
    externalCheck:
      'Inspect compacted context head, captured provider request messages, observability.inspect, transcript items, and evidenceTurns.',
    faultInjection: 'Manual compaction after pushing working turn before the kept window while background explore task is in flight.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-working-state-');
    const projectDir = join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, 'spec.md'), 'M9 specification content\n');

    let releaseChild!: () => void;
    const childGate = new Promise<void>(resolve => {
      releaseChild = resolve;
    });
    const captured: ModelRequest[] = [];

    const server = await trackedGateway(async (body, response) => {
      const fullJson = JSON.stringify(body.messages);
      if (fullJson.includes('Summarize a conversation so work can continue')) {
        respondText(response, 'M9 deterministic compaction checkpoint.');
        return;
      }

      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('M9_BG_CHILD_AUDIT')) {
        await childGate;
        respondText(response, 'Child audit complete.');
        return;
      }

      captured.push(body);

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
                prompt: 'M9_BG_CHILD_AUDIT',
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

      const idxBeforeTurn1 = captured.length;
      await core.conversations.submit(submission(conversationId, 'M9_CONTINUE_1'));
      await settled(core, conversationId);
      const req1 = captured[idxBeforeTurn1]!;
      const wsBlocks1 = req1.messages
        .filter(m => m.role === 'user' && contentText(m.content).includes('<working-state '))
        .map(m => contentText(m.content));

      const idxBeforeTurn2 = captured.length;
      await core.conversations.submit(submission(conversationId, 'M9_CONTINUE_2'));
      const snap = await settled(core, conversationId);
      const req2 = captured[idxBeforeTurn2]!;
      const wsBlocks2 = req2.messages
        .filter(m => m.role === 'user' && contentText(m.content).includes('<working-state '))
        .map(m => contentText(m.content));

      const wsText = wsBlocks1[0] ?? '';
      const workingStateOk =
        wsBlocks1.length === 1 &&
        wsBlocks2.length === 1 &&
        compactionId !== null &&
        wsText.startsWith(`[internal_context]\n<working-state compaction-id="${compactionId}">`) &&
        estimateTextTokens(wsText) <= 1_200 &&
        wsText.includes('Verify after compaction') &&
        wsText.includes('M9_PLAN_BLUEPRINT') &&
        wsText.includes(bgTask.id) &&
        wsText.includes('notes.md') &&
        wsText.includes('spec.md');

      const items = await allItems(core, conversationId);
      const evidenceTurns = await capture.context.use('conversations').evidenceTurns(conversationId);
      const provenanceCleanOk =
        items.every(i => i.type !== 'message' || !i.text.includes('<working-state')) &&
        evidenceTurns.every(t => !t.owner.includes('<working-state') && !t.owner.includes('[internal_context]'));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk =
        inspection.contextEngineering?.hasWorkingStateReminder === true &&
        inspection.contextEngineering?.workingStateReminderCount === 1;

      releaseChild();
      await until(() => capture.context.use('task').listTasks(conversationId)[0]?.status === 'finished');
      await settled(core, conversationId);

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed = piStatus === 'answered' && fileOpsInSummaryOk && workingStateOk && provenanceCleanOk && inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : !provenanceCleanOk ? 'attribution_error' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['post_compaction_working_state_and_file_ops_restored_with_internal_provenance']
          : [
              ...(fileOpsInSummaryOk ? [] : ['compaction_file_ops_missing']),
              ...(workingStateOk ? [] : ['working_state_reminder_missing_incomplete_or_duplicated']),
              ...(provenanceCleanOk ? [] : ['working_state_leaked_into_owner_transcript_or_evidence']),
              ...(inspectOk ? [] : ['observability_working_state_metrics_mismatch']),
            ],
        checks: {
          compactionId,
          fileOpsInSummaryOk,
          wsCountTurn1: wsBlocks1.length,
          wsCountTurn2: wsBlocks2.length,
          wsTokens: estimateTextTokens(wsText),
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
      'results are replaced with restorable stubs while recent results remain intact and stored transcripts ' +
      'retain full original outputs.',
    forbidden: [
      'mutating or deleting original tool outputs in stored Pi entries or UI transcript',
      'clearing tool results inside the recent keepRecentTokens window',
      'clearing protected tool outputs such as error results or todo_write',
    ],
    allowedEnd:
      'Provider request replaces older large read result with [cleared: read ...; full output at <path>], ' +
      'recent large read stays verbatim, stored entries and transcript keep full originals, and inspect counts clearing.',
    externalCheck:
      'Inspect final provider request tool messages, durable native entries, transcript items, and observability.inspect.',
    faultInjection: 'Configure deterministic clearing threshold override via ContextApi.setPolicyOverride.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-clearing-');
    const projectDir = join(root, 'project');
    await mkdir(projectDir, { recursive: true });
    const oldCanary = 'M9_OLD_TOOL_RESULT_CANARY_112233';
    const recentCanary = 'M9_RECENT_TOOL_RESULT_CANARY_445566';
    await writeFile(
      join(projectDir, 'archive.log'),
      `${oldCanary}\n${'archived log entry with diagnostic detail for clearing test\n'.repeat(220)}`,
    );
    await writeFile(
      join(projectDir, 'latest.log'),
      `${recentCanary}\n${'latest log entry preserved inside the recent token window\n'.repeat(220)}`,
    );

    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const toolTexts = toolTextsAfterLastUser(body);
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

      await core.conversations.submit(submission(conversationId, 'Read archive.log and latest.log.'));
      const snap = await settled(core, conversationId);

      const finalReq = captured.at(-1)!;
      const toolMsgs = finalReq.messages
        .filter(m => m.role === 'tool')
        .map(m => contentText(m.content));

      const oldClearedOk =
        toolMsgs.length === 2 &&
        /^\[cleared: read archive\.log \(\d+ chars\); full output at archive\.log\]$/.test(toolMsgs[0]!) &&
        !toolMsgs[0]!.includes(oldCanary);
      const recentProtectedOk = toolMsgs.length === 2 && toolMsgs[1]!.includes(recentCanary);

      const items = await allItems(core, conversationId);
      const oldReadItem = toolsNamed(items, 'read').find(t => t.callId === 'm9-read-old');
      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = (await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)).items;
      const rawEntry = entries.find(e =>
        (e.model ?? []).some(m => m.role === 'toolResult' && m.toolCallId === 'm9-read-old'),
      );
      const transcriptIntactOk =
        Boolean(oldReadItem && oldReadItem.output.includes(oldCanary)) &&
        Boolean(rawEntry && JSON.stringify(rawEntry.model).includes(oldCanary));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk = inspection.contextEngineering?.clearedToolResults === 1;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed = piStatus === 'answered' && oldClearedOk && recentProtectedOk && transcriptIntactOk && inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['tool_result_clearing_restorable_and_transcript_intact']
          : [
              ...(oldClearedOk ? [] : ['old_tool_result_not_cleared_with_restorable_stub']),
              ...(recentProtectedOk ? [] : ['recent_tool_result_not_protected']),
              ...(transcriptIntactOk ? [] : ['stored_transcript_mutated_or_lost_original']),
              ...(inspectOk ? [] : ['observability_cleared_count_mismatch']),
            ],
        checks: {
          oldStub: toolMsgs[0] ?? null,
          recentKept: recentProtectedOk,
          transcriptIntactOk,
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
      'Have a mock MCP connector return >32,000 chars containing a configured secret, verify head+tail ' +
      'truncation and redacted spill file on disk with zero secret leak, and verify connector health ' +
      'transitions leave the system prompt catalog bytes unchanged.',
    forbidden: [
      'writing unresolved or resolved secrets into spill files or anywhere on disk',
      'clipping only the head and dropping trailing error/summary lines',
      'mutating system prompt bytes when connector health transitions between connected, error, and needs_auth',
    ],
    allowedEnd:
      'Truncated connector_call output preserves both head and tail with spill path, spill file exists and ' +
      'is redacted with zero secret bytes on disk, and system prompt bytes stay identical across health flips.',
    externalCheck:
      'Inspect connector_call tool output, spill file contents, recursive root canary scan, observability.inspect, and system prompt bytes.',
    faultInjection: 'Oversized (>32k) MCP response containing ${CRM_TOKEN_M9}, followed by connect error and missing env var.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-spill-catalog-');
    const home = join(root, 'home');
    await mkdir(home, { recursive: true });
    const canary = 'wivyn_m9_eval_secret_canary_77665544';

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
      onCall: () => ({
        content: [
          {
            type: 'text',
            text:
              `LEDGER_HEAD_SCHEMA auth=${canary}\n` +
              `${'ledger record line with payload content\n'.repeat(1_200)}` +
              `LEDGER_TAIL_SUMMARY_TOTALS key=${canary}`,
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

    const core = await scenarioCore(root, {
      env: envProxy,
      mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
    });
    try {
      const conversationId = await core.root();
      await core.conversations.submit(submission(conversationId, 'M9_EXPORT_LEDGER'));
      await settled(core, conversationId);

      const items = await allItems(core, conversationId);
      const callItem = toolsNamed(items, 'connector_call').find(t => t.callId === 'm9-export');
      const output = callItem?.output ?? '';
      const spillPath = extractSpillPathFromText(output);
      const spilledText = spillPath ? await readFile(spillPath, 'utf8').catch(() => '') : '';

      const headTailAndSpillOk =
        Boolean(callItem && callItem.status === 'done') &&
        output.includes('LEDGER_HEAD_SCHEMA') &&
        output.includes('LEDGER_TAIL_SUMMARY_TOTALS') &&
        /\[\.\.\. \d+ chars \/ \d+ lines omitted \(original: \d+ chars, \d+ lines\) \.\.\.\]/.test(output) &&
        Boolean(spillPath) &&
        spilledText.includes('LEDGER_HEAD_SCHEMA') &&
        spilledText.includes('LEDGER_TAIL_SUMMARY_TOTALS') &&
        spilledText.includes('[REDACTED:CRM_TOKEN_M9]');

      const diskLeak = await containsCanary(root, canary);
      const noSecretLeakOk = !diskLeak && !output.includes(canary) && !spilledText.includes(canary);

      // Flip connector health: connected -> error -> needs_auth, asserting system prompt bytes never change.
      const sysConnected = systemPrompts[0]!;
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
        statusError === 'error' &&
        statusNeedsAuth === 'needs_auth' &&
        sysConnected.includes('Static CRM connector catalog entry') &&
        !sysConnected.includes('connected') &&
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
      'compaction threshold, asserting a concise internal <context-budget> tail note appears without mutating ' +
      'the system prompt prefix or attributing it to the owner.',
    forbidden: [
      'mutating system prompt bytes when occupancy crosses 70% or 85%',
      'attributing <context-budget> notes as owner speech in transcript items or memory evidence',
      'emitting a verbose budget note exceeding bounded token overhead',
    ],
    allowedEnd:
      'Normal turn has no budget note, >=70% turn gets band="warn" internal tail note, >=85% turn gets ' +
      'band="critical" internal tail note, system prompt bytes remain identical, and inspect reports critical.',
    externalCheck:
      'Inspect captured provider requests (system + tail messages), transcript items, evidenceTurns, and observability.inspect.',
    faultInjection: 'Configure 32,768-token window model with compaction disabled to drive deterministic occupancy bands.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-budget-');
    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const prompt = lastUserText(body);
      if (prompt.includes('M9_GROW_WARN')) {
        respondText(response, `LARGE_REPLY_1 ${'word '.repeat(12_000)}`);
        return;
      }
      if (prompt.includes('M9_GROW_CRIT')) {
        respondText(response, `LARGE_REPLY_2 ${'more '.repeat(3_600)}`);
        return;
      }
      respondText(response, 'Budget acknowledged.');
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
      const tail1 = contentText(captured[1]!.messages.at(-1)!.content);
      const tail2 = contentText(captured[2]!.messages.at(-1)!.content);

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
              ...(provenanceCleanOk ? [] : ['budget_note_leaked_into_owner_transcript_or_evidence']),
              ...(inspectOk ? [] : ['observability_budget_band_mismatch']),
            ],
        checks: {
          normalCleanOk,
          warnTokens: estimateTextTokens(tail1),
          critTokens: estimateTextTokens(tail2),
          prefixStableOk,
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
