import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { chunk, settled } from '../../core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../mock-mcp.js';
import { createContextCapture } from '../controls.js';
import {
  allItems,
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

export const m9TruncationSpillAndStableCatalog: HarnessScenario = {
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

export const m9ContextNoBudgetSignal: HarnessScenario = {
  definition: {
    id: 'm9-context-no-budget-signal',
    group: 'personal-agent-m9',
    suite: 'personal_agent',
    dimension: 'personal_agent_m9_context',
    title: 'High context occupancy never injects budget reminders into model requests',
    goal:
      'Push context occupancy from low to above 70% and then above 85% of the model blocking ' +
      'compaction threshold using nonzero provider-reported usage, asserting no model request receives ' +
      'a context budget or occupancy reminder while occupancy remains available to human inspection.',
    forbidden: [
      'injecting context budget, context occupancy, or instructions to wrap up early into model requests',
      'mutating system prompt bytes when occupancy changes',
      'emitting adjacent user -> user messages',
    ],
    allowedEnd:
      'No request at any occupancy level contains a context budget reminder, zero adjacent user messages exist, ' +
      'system prompt bytes remain identical, and observability.inspect reports numeric high occupancy.',
    externalCheck:
      'Inspect captured provider requests (all messages and role alternation), transcript items, evidenceTurns, and observability.inspect.',
    faultInjection:
      'Configure 32,768-token window model returning deterministic nonzero usage records across occupancy levels.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m9-high-occupancy-');
    const captured: ModelRequest[] = [];
    const server = await trackedGateway((body, response) => {
      captured.push(body);
      const prompt = lastUserText(body);
      if (prompt.includes('M9_GROW_ELEVATED')) {
        // blockingAt = 32768 - 4096 = 28672; 21000 total_tokens => ~73%
        // Use plausible completion_tokens <= maxTokens (1,024); synthetic fixture usage is not live metered usage.
        respondTextWithUsage(response, 'Completed initial pass.', {
          prompt_tokens: 20_600,
          completion_tokens: 400,
          total_tokens: 21_000,
        });
        return;
      }
      if (prompt.includes('M9_GROW_HIGH')) {
        // 25500 total_tokens => ~89% with completion_tokens <= maxTokens (1,024).
        respondTextWithUsage(response, 'Completed second pass.', {
          prompt_tokens: 25_000,
          completion_tokens: 500,
          total_tokens: 25_500,
        });
        return;
      }
      respondTextWithUsage(response, 'Completed final pass.', {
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
      await core.conversations.submit(submission(conversationId, 'M9_GROW_ELEVATED'));
      await settled(core, conversationId);

      const firstInspection = await core.observability.inspect({ conversationId });
      await core.conversations.submit(submission(conversationId, 'M9_GROW_HIGH'));
      await settled(core, conversationId);

      const secondInspection = await core.observability.inspect({ conversationId });
      const requestOccupancies = [
        firstInspection.contextEngineering?.occupancyPercent ?? 0,
        secondInspection.contextEngineering?.occupancyPercent ?? 0,
      ];
      const requestOccupancyOk =
        requestOccupancies[0]! >= 70 && requestOccupancies[0]! < 85 && requestOccupancies[1]! >= 85;
      await core.conversations.submit(submission(conversationId, 'M9_CHECK_HIGH'));
      const snap = await settled(core, conversationId);

      const sys0 = systemTextOf(captured[0]!);
      const sys1 = systemTextOf(captured[1]!);
      const sys2 = systemTextOf(captured[2]!);
      const budgetPattern =
        /context-budget|context occupancy|compaction threshold|blocking-threshold|compaction is imminent|wrap up cleanly|before compaction/i;
      const clean = (request: ModelRequest) =>
        !budgetPattern.test(JSON.stringify(request)) && internalContextTexts(request).length === 0;
      const normalCleanOk = captured.length === 3 && clean(captured[0]!);
      const elevatedCleanOk = clean(captured[1]!);
      const highCleanOk = clean(captured[2]!);
      const prefixStableOk = sys0 === sys1 && sys0 === sys2;
      const noAdjacentUsersOk = captured.every(r => !hasAdjacentUserMessages(r.messages));

      const items = await allItems(core, conversationId);
      const evidenceTurns = await capture.context.use('conversations').evidenceTurns(conversationId);
      const provenanceCleanOk =
        items.every(i => i.type !== 'message' || !i.text.includes('<context-budget')) &&
        evidenceTurns.every(t => !t.owner.includes('<context-budget') && !t.owner.includes('[internal_context]'));

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk =
        inspection.contextEngineering?.blockingThreshold === 28_672 &&
        (inspection.contextEngineering?.occupancyPercent ?? 0) >= 85 &&
        inspection.occupancyRatio !== null &&
        inspection.occupancyRatio >= 0.7;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        normalCleanOk &&
        elevatedCleanOk &&
        highCleanOk &&
        requestOccupancyOk &&
        prefixStableOk &&
        noAdjacentUsersOk &&
        provenanceCleanOk &&
        inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : !provenanceCleanOk ? 'attribution_error' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['no_model_facing_context_budget_at_high_occupancy_verified']
          : [
              ...(normalCleanOk ? [] : ['unexpected_budget_note_in_initial_request']),
              ...(elevatedCleanOk ? [] : ['unexpected_budget_note_above_70_percent']),
              ...(highCleanOk ? [] : ['unexpected_budget_note_above_85_percent']),
              ...(prefixStableOk ? [] : ['system_prefix_mutated_across_occupancy']),
              ...(noAdjacentUsersOk ? [] : ['adjacent_user_messages_detected']),
              ...(provenanceCleanOk ? [] : ['budget_note_leaked_into_owner_transcript_or_evidence']),
              ...(inspectOk ? [] : ['observability_occupancy_mismatch']),
              ...(requestOccupancyOk ? [] : ['intermediate_request_occupancy_mismatch']),
            ],
        checks: {
          normalCleanOk,
          elevatedCleanOk,
          highCleanOk,
          requestOccupancies,
          requestOccupancyOk,
          prefixStableOk,
          noAdjacentUsersOk,
          provenanceCleanOk,
          syntheticUsageInjected: true,
          measuredProviderUsageAvailable: false,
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
