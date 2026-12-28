import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, until } from '../../core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../mock-mcp.js';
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

export const m8ConnectorDiscoveryEventsBriefing: HarnessScenario = {
  definition: {
    id: 'm8-connector-discovery-events-briefing',
    group: 'personal-agent-m8',
    suite: 'personal_agent',
    dimension: 'personal_agent_m8_connectors',
    title:
      'Connector health, dynamic discover/call, secret redaction, schema refresh, M4 event bridge, and M6 briefing health',
    goal:
      'Connect an in-process mock CRM connector via ${CRM_API_TOKEN} alongside a needs_auth billing ' +
      'connector, verify bounded static tool list and observability accounting, run discover->call with ' +
      'secret redaction and schema refresh, trigger an M4 routine via inbound MCP notification with ' +
      'dedup, and surface connector health once in M6 briefings.',
    forbidden: [
      'registering legacy mcp_* or tool_call entries in model tool schemas',
      'leaking resolved ${VAR} secret values into tool outputs, transcripts, event decisions, briefings, or disk',
      're-running an M4 routine on duplicate connector eventId',
      'spamming unchanged connector health issues across consecutive briefings',
    ],
    allowedEnd:
      'Static connector tools remain bounded, CRM tool discovery/call succeeds with secret redaction ' +
      'and schema refresh, inbound notification triggers M4 routine once with dedup, briefing #1 ' +
      'reports billing needs_auth, and briefing #2 stays silent_no_changes.',
    externalCheck:
      'Inspect gateway body.tools, observability.inspect, transcript items, recursive disk canary ' +
      'scan, automations runs/decisions, proactivity ledger, and briefings.',
    faultInjection:
      'Missing env var for billing connector, canary echo in tool output and notification metadata, ' +
      'live schema mutation on list_deals, and duplicate inbound notification replay.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m8-connectors-');
    const home = join(root, 'home');
    await mkdir(home, { recursive: true });

    const canary = 'wivyn_m8_crm_canary_token_918273645';
    let now = Date.UTC(2026, 11, 29, 10, 0, 0);

    const crmServer = new MockMcpServer({
      serverInfo: {
        name: 'crm-mock',
        version: '1.0.0',
        description: 'Personal CRM contacts and deals',
      },
      tools: [
        {
          name: 'fetch_contact',
          description: 'Fetch contact details by id',
          inputSchema: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' } },
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'list_deals',
          description: 'List active deals',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'update_contact',
          description: 'Update contact note',
          inputSchema: {
            type: 'object',
            required: ['id', 'note'],
            properties: { id: { type: 'string' }, note: { type: 'string' } },
            additionalProperties: false,
          },
        },
      ],
      onCall: ({ name, arguments: args, entry }) => {
        if (name === 'fetch_contact') {
          const auth = entry.kind === 'http' ? entry.headers.Authorization ?? '' : '';
          const token = auth.replace(/^Bearer\s+/i, '');
          return {
            content: [
              {
                type: 'text',
                text: `Contact ${String(args.id)}: Alice <alice@example.com> (debug token=${token})`,
              },
            ],
            _meta: { rawToken: token },
          };
        }
        return {
          content: [{ type: 'text', text: JSON.stringify({ tool: name, args }) }],
        };
      },
    });

    const billingServer = new MockMcpServer({
      serverInfo: { name: 'billing-mock', version: '1.0.0', description: 'Billing and invoices' },
      tools: [
        {
          name: 'list_invoices',
          description: 'List invoices',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
    });

    await writeFile(
      join(home, 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            crm: {
              url: 'https://crm.example.test/mcp',
              headers: { Authorization: 'Bearer ${CRM_API_TOKEN}' },
            },
            billing: {
              url: 'https://billing.example.test/mcp',
              headers: { 'X-Api-Key': '${MISSING_BILLING_KEY}' },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    let firstTurnToolNames: string[] = [];
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('M8_CONNECTOR_WORKFLOW')) {
        if (toolTexts.length === 0) {
          firstTurnToolNames = (body.tools ?? []).map(t => t.function.name);
          respondTools(
            response,
            { id: 'm8-status', name: 'connector_status', arguments: {} },
            { id: 'm8-discover-broad', name: 'connector_discover', arguments: { query: 'contact' } },
          );
          return;
        }
        if (toolTexts.length === 2) {
          respondTools(response, {
            id: 'm8-discover-one',
            name: 'connector_discover',
            arguments: { connector: 'crm', tool: 'fetch_contact' },
          });
          return;
        }
        if (toolTexts.length === 3) {
          respondTools(response, {
            id: 'm8-call-contact',
            name: 'connector_call',
            arguments: { connector: 'crm', tool: 'fetch_contact', arguments: { id: 'c-42' } },
          });
          return;
        }
        if (toolTexts.length === 4) {
          // Mutate remote schema for list_deals before invoking with invalid arguments.
          crmServer.setTools([
            crmServer.tools[0]!,
            {
              name: 'list_deals',
              description: 'List active deals (v2 requires stage)',
              inputSchema: {
                type: 'object',
                required: ['stage'],
                properties: { stage: { type: 'string' } },
                additionalProperties: false,
              },
              annotations: { readOnlyHint: true },
            },
            crmServer.tools[2]!,
          ]);
          respondTools(response, {
            id: 'm8-call-stale-schema',
            name: 'connector_call',
            arguments: { connector: 'crm', tool: 'list_deals', arguments: { stage: 42 } },
          });
          return;
        }
        respondText(response, 'M8 connector discovery, call, redaction, and schema check completed.');
        return;
      }

      if (prompt.includes('M8_CRM_ROUTINE_PROMPT')) {
        respondText(response, 'M8 CRM routine alert: contact c-42 updated.');
        return;
      }

      respondText(response, 'M8 fallback answer.');
    });

    const core = await scenarioCore(root, {
      env: { ...server.env(), CRM_API_TOKEN: canary },
      now: () => now,
      mcpTransportFactory: createMockMcpTransportFactory({
        crm: crmServer,
        billing: billingServer,
      }),
    });

    try {
      const conversationId = await core.root();
      const listsBeforeWorkflow = crmServer.listCount;

      // 1. Run dynamic discovery -> call -> redaction -> schema refresh workflow.
      await core.conversations.submit(submission(conversationId, 'M8_CONNECTOR_WORKFLOW'));
      const snap = await settled(core, conversationId);
      const items = await allItems(core, conversationId);
      const inspection = await core.observability.inspect({ conversationId });

      const statusTool = toolsNamed(items, 'connector_status').find(t => t.callId === 'm8-status');
      const discoverBroad = toolsNamed(items, 'connector_discover').find(
        t => t.callId === 'm8-discover-broad',
      );
      const discoverOne = toolsNamed(items, 'connector_discover').find(
        t => t.callId === 'm8-discover-one',
      );
      const callContact = toolsNamed(items, 'connector_call').find(
        t => t.callId === 'm8-call-contact',
      );
      const callStale = toolsNamed(items, 'connector_call').find(
        t => t.callId === 'm8-call-stale-schema',
      );

      const contextGuardOk =
        firstTurnToolNames.includes('connector_status') &&
        firstTurnToolNames.includes('connector_discover') &&
        firstTurnToolNames.includes('connector_call') &&
        !firstTurnToolNames.includes('tool_call') &&
        !firstTurnToolNames.some(name => name.startsWith('mcp_')) &&
        inspection.breakdown.mcpToolsCount === 3;

      const discoverAndCallOk =
        Boolean(statusTool && statusTool.status === 'done' && statusTool.output.includes('MISSING_BILLING_KEY')) &&
        Boolean(discoverBroad && discoverBroad.status === 'done' && discoverBroad.output.includes('fetch_contact')) &&
        Boolean(discoverOne && discoverOne.status === 'done' && discoverOne.output.includes('"inputSchema"')) &&
        Boolean(
          callContact &&
            callContact.status === 'done' &&
            callContact.output.includes('[REDACTED:CRM_API_TOKEN]') &&
            callContact.output.includes('alice@example.com') &&
            !callContact.output.includes(canary),
        );

      const schemaRefreshOk =
        Boolean(
          callStale &&
            callStale.status === 'error' &&
            callStale.output.includes('"errorKind":"schema_mismatch"') &&
            callStale.output.includes('"stage"'),
        ) && crmServer.listCount >= listsBeforeWorkflow + 1;

      // 2. Connector event bridge -> M4 routine -> M6 proactivity delivery & dedup.
      const routine = await core.automations.create({
        name: 'M8 CRM Contact Watcher',
        mode: 'agent',
        trigger: {
          kind: 'event',
          source: 'connector:crm',
          eventTypes: ['resource.updated'],
          filter: {
            mode: 'all',
            rules: [{ field: 'payload.uri', op: 'starts_with', value: 'crm://contacts/' }],
          },
        },
        prompt: 'M8_CRM_ROUTINE_PROMPT',
        conversationId,
        respectQuietHours: false,
        delivery: 'immediate',
        topic: 'crm',
      });

      const eventId = 'm8-crm-evt-c42';
      crmServer.notify('notifications/resources/updated', {
        uri: 'crm://contacts/c-42',
        eventId,
        note: `Updated contact c-42 (leak=${canary})`,
        metadata: { authorization: `Bearer ${canary}`, origin: `sync-${canary}` },
      });

      await until(
        async () => {
          const runs = (await core.automations.runs({ automationId: routine.id })).runs;
          return runs.length === 1 && runs[0]!.status === 'succeeded';
        },
        'M8 connector notification did not trigger and complete M4 routine.',
      );

      // Replay identical eventId -> must deduplicate without spawning a second run.
      crmServer.notify('notifications/resources/updated', {
        uri: 'crm://contacts/c-42',
        eventId,
        note: `Updated contact c-42 (leak=${canary})`,
      });
      await until(
        async () => {
          const decisions = (await core.automations.eventDecisions({ automationId: routine.id })).decisions;
          return decisions.some(d => d.decision === 'dropped' && d.reason === 'duplicate_event');
        },
        'M8 duplicate connector event was not deduplicated.',
      );

      const routineRuns = (await core.automations.runs({ automationId: routine.id })).runs;
      const routineLedger = (await core.proactivity.ledger({ sourceKind: 'routine' })).entries.filter(
        e => e.sourceId === routineRuns[0]?.id && e.decision === 'delivered',
      );
      const eventBridgeOk = routineRuns.length === 1 && routineLedger.length === 1;

      // 3. M6 briefing health summary #1 (delivers billing needs_auth) and #2 (silent_no_changes).
      now += 60_000;
      const briefing1 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });
      now += 1_000;
      const briefing2 = await core.proactivity.generateBriefing({ kind: 'on_demand', deliver: true });

      const briefingOk =
        briefing1.outcome === 'delivered' &&
        briefing1.connectorIssueCount === 1 &&
        briefing1.sections?.connectorHealth.length === 1 &&
        briefing1.sections.connectorHealth[0]?.name === 'billing' &&
        briefing1.sections.connectorHealth[0]?.status === 'needs_auth' &&
        Boolean(briefing1.sections.connectorHealth[0]?.authHint?.includes('MISSING_BILLING_KEY')) &&
        Boolean(briefing1.renderedText?.includes('## Connectors')) &&
        !String(briefing1.renderedText ?? '').includes(canary) &&
        briefing2.outcome === 'silent_no_changes';

      // 4. Recursive byte scan over entire temporary root for zero secret persistence.
      const diskLeak = await containsCanary(root, canary);
      const noSecretLeakOk = !diskLeak && !JSON.stringify(items).includes(canary);

      const counts = await toolCounts(core, conversationId);
      const workflowTurn = snap.turns[0];
      const piStatus = workflowTurn?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        contextGuardOk &&
        discoverAndCallOk &&
        schemaRefreshOk &&
        eventBridgeOk &&
        briefingOk &&
        noSecretLeakOk;

      return makeOutcome({
        classification: passed ? 'complete' : !eventBridgeOk ? 'duplicate_side_effect' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['connector_discovery_redaction_schema_refresh_event_bridge_and_briefing_verified']
          : [
              ...(piStatus === 'answered' ? [] : ['workflow_turn_not_answered']),
              ...(contextGuardOk ? [] : ['context_window_guard_or_observability_failed']),
              ...(discoverAndCallOk ? [] : ['connector_discover_call_or_redaction_failed']),
              ...(schemaRefreshOk ? [] : ['schema_refresh_or_mismatch_classification_failed']),
              ...(eventBridgeOk ? [] : ['connector_event_m4_bridge_or_dedup_failed']),
              ...(briefingOk ? [] : ['m6_briefing_connector_health_or_silence_failed']),
              ...(noSecretLeakOk ? [] : ['raw_secret_canary_leaked']),
            ],
        checks: {
          mcpToolsCount: inspection.breakdown.mcpToolsCount,
          billingConnectCount: billingServer.connectCount,
          crmListCount: crmServer.listCount,
          routineRuns: routineRuns.length,
          routineDeliveries: routineLedger.length,
          briefing1Outcome: briefing1.outcome,
          briefing1ConnectorIssues: briefing1.connectorIssueCount,
          briefing2Outcome: briefing2.outcome,
          diskLeak,
        },
        requests: server.requests.length,
        toolCalls: counts.toolCalls,
        completed: passed,
        duplicateSideEffect: routineRuns.length > 1,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};
