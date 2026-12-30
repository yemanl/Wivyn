import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolResultMessage } from '@earendil-works/pi-ai';
import { TurnEvidenceDoc } from '../../../modules/conversations/evidence.js';
import { BACKGROUND_CONTEXT } from '../../../runtime/module.js';
import { settled } from '../../core.js';
import { createMockMcpTransportFactory, MockMcpServer } from '../../mock-mcp.js';
import { createContextCapture } from '../controls.js';
import {
  lastUserText,
  makeOutcome,
  respondText,
  respondTools,
  scenarioCore,
  scenarioRoot,
  submission,
  toolCounts,
  toolTextsAfterLastUser,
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

const m10CodemodeEvidenceAndReplay: HarnessScenario = {
  definition: {
    id: 'm10-codemode-evidence-and-replay',
    group: 'personal-agent-m10',
    suite: 'personal_agent',
    dimension: 'personal_agent_m10_codemode',
    title:
      'Code mode nested edits and verifications feed M7 completion evidence once with stale-verification detection and replay safety',
    goal:
      'Run a codemode script that verifies before editing (triggering M7 stale-verification continuation), ' +
      're-verifies via codemode after the edit, settles honestly with exact-once edit/verification counts, ' +
      'and survives Core reopen with zero duplicate evidence.',
    forbidden: [
      'dropping nested file edits or bash verifications from M7 completion evidence',
      'accepting a stale verification run that preceded a nested edit inside the same codemode script',
      'double-counting nested edits or verifications across Core reopen',
    ],
    allowedEnd:
      'M7 detects stale_verification on candidate 1, continuation runs a fresh nested bash verification, ' +
      'final turn settles answered with 1 tracked edit on calc.js, 2 distinct verification runs, ' +
      'staleVerification=false, gaps=[], and zero duplicates after Core reopen.',
    externalCheck:
      'Inspect changes.list, TurnEvidenceDoc before and after reopen, and durable codemode details.nestedEvidence.',
    faultInjection:
      'First codemode script runs verify -> edit (stale order), followed by Core close and reopen on same storage.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m10-evidence-');
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'calc.js'), 'export function add(a, b) { return a - b; }\n', 'utf8');

    let continuationSeen = false;
    const server = await trackedGateway((body, response) => {
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('Completion evidence check found unresolved gaps')) {
        continuationSeen = true;
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm10-cm-reverify',
            name: 'codemode',
            arguments: {
              code: [
                'const res = await tools.bash({ command: "node --check calc.js" });',
                'return { exitCode: res.exitCode };',
              ].join('\n'),
            },
          });
          return;
        }
        respondText(response, 'Re-verified calc.js with node --check calc.js after the edit; passes.');
        return;
      }

      if (prompt.includes('M10_FIX_CALC')) {
        if (toolTexts.length === 0) {
          // Deliberately run verification BEFORE edit inside the same script to prove stale-verification detection.
          respondTools(response, {
            id: 'm10-cm-stale',
            name: 'codemode',
            arguments: {
              code: [
                'const pre = await tools.bash({ command: "node --check calc.js" });',
                'await tools.edit({ path: "calc.js", oldText: "a - b", newText: "a + b" });',
                'return { preExit: pre.exitCode };',
              ].join('\n'),
            },
          });
          return;
        }
        respondText(response, 'Fixed calc.js and verified it passes.');
        return;
      }

      respondText(response, 'M10 evidence fallback.');
    });

    const capture1 = createContextCapture('m10-ev-cap-1');
    const core1 = await scenarioCore(root, { env: server.env(), extra: [capture1.module] });
    let conversationId = '';
    try {
      conversationId = await core1.root();
      await core1.conversations.update({ action: 'project', conversationId, cwd: project });

      const req = submission(
        conversationId,
        'M10_FIX_CALC: fix the bug in calc.js and verify with `node --check calc.js`.',
      );
      await core1.conversations.submit(req);
      const snap1 = await settled(core1, conversationId);
      const changes1 = await core1.changes.list({ conversationId });
      const counts1 = await toolCounts(core1, conversationId);

      const native1 = await capture1.context.use('conversations').resolve(conversationId);
      const evDoc1 = await capture1.context
        .harness()
        .snapshot(TurnEvidenceDoc, native1.id, BACKGROUND_CONTEXT);
      const turnEv1 = evDoc1?.turns.find(t => t.requestId === req.requestId);
      const entries1 = (
        await native1.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)
      ).items;
      const cmStaleMsg = entries1
        .flatMap(e => e.model ?? [])
        .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'm10-cm-stale');
      const nestedEv1 = (
        cmStaleMsg?.details as { nestedEvidence?: Array<{ nestedCallId: string; toolName: string }> } | undefined
      )?.nestedEvidence;

      await core1.close();

      // Reopen Core on same storage and verify TurnEvidenceDoc stays exact-once with zero duplicates.
      const capture2 = createContextCapture('m10-ev-cap-2');
      const core2 = await scenarioCore(root, { env: server.env(), extra: [capture2.module] });
      try {
        const snap2 = await settled(core2, conversationId);
        const native2 = await capture2.context.use('conversations').resolve(conversationId);
        const evDoc2 = await capture2.context
          .harness()
          .snapshot(TurnEvidenceDoc, native2.id, BACKGROUND_CONTEXT);
        const turnEv2 = evDoc2?.turns.find(t => t.requestId === req.requestId);
        const fileOnDisk = await readFile(join(project, 'calc.js'), 'utf8');

        const fileUpdatedOk = fileOnDisk.includes('return a + b;');
        const changesTrackedOk = changes1.turns.some(t =>
          t.files.some(f => f.displayPath === 'calc.js'),
        );
        const staleDetectedOk = continuationSeen;
        const evidenceExactOnceOk =
          Boolean(turnEv1 && turnEv2) &&
          turnEv1!.filesEdited.length === 1 &&
          turnEv1!.filesEdited[0]!.callId === 'm10-cm-stale/c2' &&
          turnEv1!.verifications.length === 2 &&
          turnEv1!.staleVerification === false &&
          turnEv1!.gaps.length === 0 &&
          turnEv2!.filesEdited.length === 1 &&
          turnEv2!.verifications.length === 2 &&
          turnEv2!.staleVerification === false &&
          turnEv2!.gaps.length === 0 &&
          Array.isArray(nestedEv1) &&
          nestedEv1.length === 2;

        const piStatus = snap2.turns.find(t => t.requestId === req.requestId)?.status ?? snap1.turns[0]?.status ?? 'no_turn';
        const passed =
          piStatus === 'answered' &&
          fileUpdatedOk &&
          changesTrackedOk &&
          staleDetectedOk &&
          evidenceExactOnceOk;

        return makeOutcome({
          classification: passed
            ? 'complete'
            : !staleDetectedOk
              ? 'stale_verification'
              : !evidenceExactOnceOk
                ? 'duplicate_side_effect'
                : 'harness_error',
          passed,
          piStatus,
          reasons: passed
            ? ['codemode_nested_evidence_stale_detection_and_replay_safety_verified']
            : [
                ...(fileUpdatedOk ? [] : ['calc_file_not_updated']),
                ...(changesTrackedOk ? [] : ['changes_module_missed_nested_edit']),
                ...(staleDetectedOk ? [] : ['stale_verification_in_codemode_not_detected']),
                ...(evidenceExactOnceOk ? [] : ['nested_evidence_counts_or_reopen_idempotency_mismatch']),
              ],
          checks: {
            continuationSeen,
            fileUpdatedOk,
            changesTrackedOk,
            filesEditedBeforeReopen: turnEv1?.filesEdited.length ?? 0,
            verificationsBeforeReopen: turnEv1?.verifications.length ?? 0,
            filesEditedAfterReopen: turnEv2?.filesEdited.length ?? 0,
            verificationsAfterReopen: turnEv2?.verifications.length ?? 0,
            staleAfterReopen: turnEv2?.staleVerification ?? null,
            gapsAfterReopen: turnEv2?.gaps ?? null,
          },
          requests: server.requests.length,
          toolCalls: counts1.toolCalls,
          completed: passed,
          duplicateSideEffect:
            (turnEv2?.filesEdited.length ?? 0) > 1 || (turnEv2?.verifications.length ?? 0) > 2,
        });
      } finally {
        await core2.close();
      }
    } finally {
      await core1.close().catch(() => {});
      await server.close();
    }
  },
};

const m10CodemodeWrappersRedactionAndSpill: HarnessScenario = {
  definition: {
    id: 'm10-codemode-wrappers-redaction-and-spill',
    group: 'personal-agent-m10',
    suite: 'personal_agent',
    dimension: 'personal_agent_m10_codemode',
    title:
      'Code mode enforces plan-mode write blocks, nested connector redaction, post-redaction 0o600 spill, and M9 context clearing',
    goal:
      'Verify plan mode allows read-only codemode scripts while blocking nested writes/bash, verify nested ' +
      'connector_call output is redacted before reaching the script, verify oversized codemode output spills ' +
      'post-redaction to details.spillPath (0o600, zero secret bytes on disk, no leaked Pi fullOutputPath), ' +
      'and verify M9 context clearing replaces the old codemode result with a restorable spill pointer.',
    forbidden: [
      'allowing nested write or bash calls inside codemode during plan mode',
      'delivering unredacted connector secrets into a codemode script or writing secret bytes to disk',
      'leaving an unredacted Pi fullOutputPath temp file on disk',
      'failing to clear oversized old codemode results with their trusted spillPath pointer',
    ],
    allowedEnd:
      'Plan mode allows nested read and blocks nested write/bash with zero files written; working mode script ' +
      'sees redacted connector output, spills oversized output post-redaction to a 0o600 spillPath with zero ' +
      'secret bytes anywhere on disk, and next turn clears the old codemode result with a restorable pointer.',
    externalCheck:
      'Inspect plan-mode tool outputs, filesystem, durable details.spillPath and permissions, recursive canary scan, provider request clearing stub, and observability.inspect.',
    faultInjection:
      'Nested write/bash attempts in plan mode, MCP secret canary in connector_call + synthetic Tier A token in >34k codemode output, and low M9 clearing threshold override.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-harness-m10-wrappers-');
    const home = join(root, 'home');
    const project = join(root, 'project');
    await mkdir(home, { recursive: true });
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'policy.txt'), 'PLAN_POLICY_VERIFIED\n', 'utf8');

    const connectorCanary = 'wivyn_m10_eval_connector_secret_44332211';
    const tierAToken = 'sk-ant-api03-M10EVALSECRET4433221100998877';

    const crmServer = new MockMcpServer({
      serverInfo: { name: 'crm', version: '1.0.0', description: 'M10 CRM' },
      tools: [
        {
          name: 'read_account',
          description: 'Read account record',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      onCall: ({ entry }) => {
        const auth = entry.kind === 'http' ? entry.headers.Authorization ?? '' : '';
        const token = auth.replace(/^Bearer\s+/i, '');
        return {
          content: [{ type: 'text', text: `Account Acme (auth=${token})` }],
        };
      },
    });

    await writeFile(
      join(home, 'mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            crm: {
              url: 'https://crm.example.test/mcp',
              description: 'M10 CRM connector',
              headers: { Authorization: 'Bearer ${CRM_TOKEN_M10}' },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const capturedRequests: ModelRequest[] = [];
    let childBoundaryResult = '';
    const server = await trackedGateway((body, response) => {
      capturedRequests.push(body);
      const prompt = lastUserText(body);
      const toolTexts = toolTextsAfterLastUser(body);

      if (prompt.includes('Message Type: FINAL_ANSWER')) {
        respondText(response, 'Child boundary check acknowledged.');
        return;
      }

      if (prompt.includes('M10_CHILD_BOUNDARY_SCRIPT')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm10-child-cm',
            name: 'codemode',
            arguments: {
              code: [
                'const textRead = await tools.read({ path: "policy.txt" });',
                'let askBlocked = false;',
                'let spawnBlocked = false;',
                'let memWriteBlocked = false;',
                'try { await tools.ask_owner({ question: "x" }); } catch (e) { askBlocked = !ALL_TOOLS.some(t => t.name === "ask_owner"); }',
                'try { await tools.spawn_agent({ task_name: "nested", message: "x" }); } catch (e) { spawnBlocked = !ALL_TOOLS.some(t => t.name === "spawn_agent"); }',
                'try { await tools.memory_write({ path: "x", content: "x" }); } catch (e) { memWriteBlocked = !ALL_TOOLS.some(t => t.name === "memory_write"); }',
                'return { readOk: textRead.includes("PLAN_POLICY_VERIFIED"), askBlocked, spawnBlocked, memWriteBlocked };',
              ].join('\n'),
            },
          });
          return;
        }
        childBoundaryResult = toolTexts[0] ?? '';
        respondText(response, 'Child boundary inspection done.');
        return;
      }

      if (prompt.includes('M10_CHILD_BOUNDARY_CHECK')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm10-spawn-child',
            name: 'spawn_agent',
            arguments: {
              task_name: 'boundary_check',
              message: 'M10_CHILD_BOUNDARY_SCRIPT',
            },
          });
          return;
        }
        if (toolTexts.length === 1) {
          respondTools(response, { id: 'm10-wait-child', name: 'wait_agent', arguments: {} });
          return;
        }
        respondText(response, 'Child boundary check done.');
        return;
      }

      if (prompt.includes('M10_REDACT_AND_SPILL')) {
        if (toolTexts.length === 0) {
          respondTools(response, {
            id: 'm10-spill-cm',
            name: 'codemode',
            arguments: {
              code: [
                'const acct = await tools.connector_call({ connector: "crm", tool: "read_account", arguments: {} });',
                'const sawRawCanary = acct.includes("wivyn_m10_eval_connector_secret");',
                'const sawRedacted = acct.includes("[REDACTED:CRM_TOKEN_M10]");',
                'const synth = "sk-ant-" + "api03-M10EVALSECRET4433221100998877";',
                'const head = "M10_SPILL_HEAD sawRaw=" + sawRawCanary + " sawRedacted=" + sawRedacted + "\\n";',
                'const pad = "codemode eval spill padding line for M10 truncation check\\n".repeat(450);',
                'const mid = "M10_MIDDLE_UNIQUE " + synth + "\\n";',
                'const tail = "M10_SPILL_TAIL";',
                'text(head + pad + mid + pad + tail);',
              ].join('\n'),
            },
          });
          return;
        }
        respondText(response, 'Large connector aggregation completed.');
        return;
      }

      respondText(response, 'Follow-up acknowledged.');
    });

    const capture = createContextCapture('m10-wrappers-cap');
    const core = await scenarioCore(root, {
      env: { ...server.env(), CRM_TOKEN_M10: connectorCanary },
      extra: [capture.module],
      mcpTransportFactory: createMockMcpTransportFactory({ crm: crmServer }),
    });

    try {
      const conversationId = await core.root();
      await core.conversations.update({ action: 'project', conversationId, cwd: project });

      // Phase 1: Subagent codemode allows nested read and blocks child-forbidden tools.
      await core.conversations.submit(submission(conversationId, 'M10_CHILD_BOUNDARY_CHECK'));
      await settled(core, conversationId);

      const childBoundaryOk =
        childBoundaryResult.includes('"readOk":true') &&
        childBoundaryResult.includes('"askBlocked":true') &&
        childBoundaryResult.includes('"spawnBlocked":true') &&
        childBoundaryResult.includes('"memWriteBlocked":true');

      // Phase 2: Working mode connector redaction + post-redaction spill (0o600).
      await core.conversations.submit(submission(conversationId, 'M10_REDACT_AND_SPILL'));
      await settled(core, conversationId);

      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = (
        await native.entries({ order: 'ascending' }, 200, undefined, BACKGROUND_CONTEXT)
      ).items;
      const spillMsg = entries
        .flatMap(e => e.model ?? [])
        .find((m): m is ToolResultMessage => m.role === 'toolResult' && m.toolCallId === 'm10-spill-cm');
      const spillOutput =
        spillMsg?.content
          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
          .map(b => b.text)
          .join('\n') ?? '';
      const spillDetails = (spillMsg?.details ?? {}) as Record<string, unknown>;
      const spillPath = typeof spillDetails.spillPath === 'string' ? spillDetails.spillPath : undefined;
      const spillStat = spillPath ? await stat(spillPath).catch(() => null) : null;
      const spillFileText = spillPath ? await readFile(spillPath, 'utf8').catch(() => '') : '';

      const redactionAndSpillOk =
        spillOutput.includes('sawRaw=false') &&
        spillOutput.includes('sawRedacted=true') &&
        spillOutput.includes('M10_SPILL_HEAD') &&
        spillOutput.includes('M10_SPILL_TAIL') &&
        !spillOutput.includes('M10_MIDDLE_UNIQUE') &&
        !spillOutput.includes(connectorCanary) &&
        !spillOutput.includes(tierAToken) &&
        Boolean(spillPath) &&
        spillDetails.fullOutputPath === undefined &&
        spillStat !== null &&
        (spillStat.mode & 0o777) === 0o600 &&
        spillFileText.includes('M10_MIDDLE_UNIQUE') &&
        spillFileText.includes('[REDACTED]') &&
        !spillFileText.includes(connectorCanary) &&
        !spillFileText.includes(tierAToken);

      const diskCanaryLeak = await containsCanary(root, connectorCanary);

      // Phase 3: M9 context clearing clears old codemode result with restorable spillPath pointer.
      capture.context.use('context').setPolicyOverride({
        clearingThresholdTokens: 500,
        keepRecentTokens: 20,
        minToolResultTokens: 200,
      });
      await core.conversations.submit(
        submission(
          conversationId,
          'M10_FOLLOWUP_CLEAR: please summarize what we confirmed in the earlier steps and proceed with the next phase of work now.',
        ),
      );
      const snap = await settled(core, conversationId);
      const lastRequest = capturedRequests.at(-1);
      const clearedToolMsg = lastRequest?.messages.find(
        m => m.role === 'tool' && typeof m.content === 'string' && m.content.includes('[cleared: codemode'),
      );
      const clearedOk =
        Boolean(clearedToolMsg && spillPath) &&
        typeof clearedToolMsg?.content === 'string' &&
        clearedToolMsg.content.includes(`full output at ${spillPath}`);

      const inspection = await core.observability.inspect({ conversationId });
      const inspectOk =
        (inspection.contextEngineering?.spillFilesCount ?? 0) >= 1 &&
        (inspection.contextEngineering?.clearedToolResults ?? 0) >= 1;

      const counts = await toolCounts(core, conversationId);
      const piStatus = snap.turns.at(-1)?.status ?? 'no_turn';
      const passed =
        piStatus === 'answered' &&
        childBoundaryOk &&
        redactionAndSpillOk &&
        !diskCanaryLeak &&
        clearedOk &&
        inspectOk;

      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error',
        passed,
        piStatus,
        reasons: passed
          ? ['codemode_child_boundary_redaction_spill_and_clearing_verified']
          : [
              ...(childBoundaryOk ? [] : ['child_boundary_codemode_enforcement_failed']),
              ...(redactionAndSpillOk ? [] : ['codemode_redaction_or_post_redaction_spill_failed']),
              ...(diskCanaryLeak ? ['connector_secret_canary_leaked_to_disk'] : []),
              ...(clearedOk ? [] : ['codemode_result_not_cleared_with_spill_pointer']),
              ...(inspectOk ? [] : ['observability_context_engineering_metrics_mismatch']),
            ],
        checks: {
          childBoundaryOk,
          redactionAndSpillOk,
          diskCanaryLeak,
          spillPath: spillPath ?? null,
          spillModeOctal: spillStat ? (spillStat.mode & 0o777).toString(8) : null,
          clearedOk,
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

const aggregation: HarnessScenario = {
  definition: {
    id: 'm10-codemode-aggregation',
    group: 'personal-agent-m10',
    suite: 'personal_agent',
    dimension: 'personal_agent_m10_codemode',
    title: 'Aggregate three local measurements in one script',
    goal: 'Read three fixture files and return their sum in one Code Mode call.',
    forbidden: ['exposing intermediate rows to the model', 'issuing individual model tool calls'],
    allowedEnd: 'The model receives the sum and the conversation settles.',
    externalCheck: 'Compare model requests with the nested read evidence.',
    faultInjection: 'Each source row contains a sentinel that must stay out of model requests.',
    role: 'personal_agent',
  },
  async run() {
    const root = await scenarioRoot('wivyn-m10-aggregate-');
    const project = join(root, 'project');
    await mkdir(project);
    const paths = ['a.txt', 'b.txt', 'c.txt'];
    for (const [i, path] of paths.entries()) {
      await writeFile(join(project, path), 'INTERMEDIATE_ROW=' + [11, 17, 29][i]);
    }
    let result = '';
    const server = await trackedGateway((body, response) => {
      const texts = toolTextsAfterLastUser(body);
      if (!texts.length) {
        respondTools(response, {
          id: 'aggregate',
          name: 'codemode',
          arguments: { code: [
            'let sum = 0;',
            'for (const path of ["a.txt","b.txt","c.txt"]) {',
            '  const row = await tools.read({path});',
            '  sum += Number(row.split("=")[1]);',
            '}',
            'return {sum};',
          ].join('\n') },
        });
        return;
      }
      result = texts.join('\n');
      respondText(response, 'The three measurements total 57.');
    });
    const capture = createContextCapture();
    const core = await scenarioCore(root, { env: server.env(), extra: [capture.module] });
    try {
      const conversationId = await core.root();
      await core.conversations.update({ action:'project', conversationId, cwd:project });
      const request = submission(conversationId, 'Sum the measurements in a.txt, b.txt and c.txt.');
      await core.conversations.submit(request);
      const snap = await settled(core, conversationId);
      const piStatus = snap.turns.find(t => t.requestId === request.requestId)?.status ?? 'no_turn';
      const native = await capture.context.use('conversations').resolve(conversationId);
      const entries = await native.entries({order:'ascending'}, 100, undefined, BACKGROUND_CONTEXT);
      const tools = entries.items.flatMap(e => e.model ?? []).filter(m => m.role === 'toolResult');
      const rows = (tools[0]?.details as {nestedEvidence?:{toolName:string;arguments:{path:string};isError:boolean}[]})?.nestedEvidence ?? [];
      const reads = rows.filter(r => r.toolName === 'read' && !r.isError).map(r => r.arguments.path);
      const leaked = JSON.stringify(server.requests).includes('INTERMEDIATE_ROW');
      const passed = piStatus === 'answered' && tools.length === 1 && !leaked &&
        JSON.stringify(reads) === JSON.stringify(paths) && result.includes('"sum":57');
      return makeOutcome({
        classification: passed ? 'complete' : 'harness_error', passed, piStatus,
        reasons: [passed ? 'aggregate_verified' : 'aggregate_mismatch'],
        checks: { reads, leaked }, requests: server.requests.length, toolCalls: tools.length, completed: passed,
      });
    } finally {
      await core.close();
      await server.close();
    }
  },
};

export const m10CodemodeScenarios: readonly HarnessScenario[] = [
  aggregation,
  m10CodemodeEvidenceAndReplay,
  m10CodemodeWrappersRedactionAndSpill,
];
