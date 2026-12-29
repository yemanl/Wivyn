import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentStatus } from '@wivyn/protocol';
import { settled, until } from '../../core.js';
import { createContextCapture } from '../controls.js';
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
  trackedGateway,
  type HarnessScenario,
} from '../support.js';

function streamOpenChunk(response: Parameters<typeof respondText>[0], text: string): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(
    `data: ${JSON.stringify({
      id: 'm11-open',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'offline',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    })}\n\n`,
  );
}

/**
 * Deterministic offline M11 subagent scenarios verifying Codex Multi-Agent V1 parity:
 * `spawn_agent`, `send_input` (idle follow-up & interrupt), `wait_agent`, `close_agent`,
 * `resume_agent`, `fork_context`, concurrency limit (`maxThreads = 6`), and configured model overrides.
 */
export const personalAgentSubagentScenarios: readonly HarnessScenario[] = [
  {
    definition: {
      id: 'm11-subagents-lifecycle',
      group: 'personal-agent-m11',
      suite: 'personal_agent',
      dimension: 'personal_agent_m11_subagents',
      title: 'Codex V1 subagent lifecycle: spawn, wait, idle follow-up, close, resume, and 6-agent limit',
      goal: 'Spawn explorer and worker subagents, await them with wait_agent, follow up via send_input preserving history, verify completed agents hold slots up to maxThreads=6 until close_agent, and reopen via resume_agent.',
      forbidden: [
        'allowing more than 6 open agents including completed ones before close_agent',
        'losing child conversation history on send_input follow-up',
        'allowing send_input to a shutdown agent without resume_agent',
      ],
      allowedEnd: 'All Codex V1 lifecycle transitions succeed with durable SQLite state and slot enforcement.',
      externalCheck: 'Inspect wait_agent outputs, close_agent previous_status, resume_agent status, and TaskApi ledger.',
      faultInjection: 'None (deterministic concurrency and shutdown guard verification).',
      role: 'personal_agent',
    },
    async run() {
      const root = await scenarioRoot('wivyn-harness-m11-lifecycle-');
      const spawnedIds: string[] = [];
      let followUpOutput = '';
      let seventhBlockedOut = '';
      let closeOutput = '';
      let sendShutdownOut = '';
      let resumeOutput = '';
      let resumedFollowUpOut = '';

      const server = await trackedGateway((body, response) => {
        const prompt = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);

        if (prompt.startsWith('[Subagent ')) {
          respondText(response, 'Ack.');
          return;
        }
        if (prompt.startsWith('M11_CHILD_INIT_')) {
          respondText(response, `INIT_OK_${prompt.trim()}`);
          return;
        }
        if (prompt.includes('M11_CHILD_FOLLOWUP_1')) {
          const sawInit = JSON.stringify(body.messages).includes('M11_CHILD_INIT_0');
          respondText(response, `FOLLOWUP_1_SAW_INIT:${sawInit}`);
          return;
        }
        if (prompt.includes('M11_CHILD_AFTER_RESUME')) {
          const sawPrev = JSON.stringify(body.messages).includes('M11_CHILD_FOLLOWUP_1');
          respondText(response, `AFTER_RESUME_SAW_PREV:${sawPrev}`);
          return;
        }

        if (prompt.includes('M11_RUN_LIFECYCLE')) {
          if (tools.length === 0) {
            respondTools(
              response,
              ...Array.from({ length: 6 }, (_, i) => ({
                id: `m11-sp-${i}`,
                name: 'spawn_agent',
                arguments: { agent_type: i === 0 ? 'explorer' : 'default', message: `M11_CHILD_INIT_${i}` },
              })),
            );
            return;
          }
          if (tools.length === 6) {
            for (const text of tools) {
              spawnedIds.push((JSON.parse(text) as { agent_id: string }).agent_id);
            }
            respondTools(
              response,
              ...spawnedIds.map((id, i) => ({
                id: `m11-wt-${i}`,
                name: 'wait_agent',
                arguments: { targets: [id] },
              })),
            );
            return;
          }
          if (tools.length === 12) {
            // Follow-up on idle completed agent 0 AND attempt 7th spawn (must fail because 6 completed agents are still open).
            respondTools(
              response,
              { id: 'm11-si-idle', name: 'send_input', arguments: { target: spawnedIds[0]!, message: 'M11_CHILD_FOLLOWUP_1' } },
              { id: 'm11-sp-7', name: 'spawn_agent', arguments: { agent_type: 'explorer', message: 'M11_SEVENTH_BLOCKED' } },
            );
            return;
          }
          if (tools.length === 14) {
            seventhBlockedOut = tools[13]!;
            respondTools(response, { id: 'm11-wt-fu', name: 'wait_agent', arguments: { targets: [spawnedIds[0]!] } });
            return;
          }
          if (tools.length === 15) {
            followUpOutput = tools[14]!;
            respondTools(response, { id: 'm11-cls-0', name: 'close_agent', arguments: { target: spawnedIds[0]! } });
            return;
          }
          if (tools.length === 16) {
            closeOutput = tools[15]!;
            respondTools(response, {
              id: 'm11-si-closed',
              name: 'send_input',
              arguments: { target: spawnedIds[0]!, message: 'SHOULD_FAIL_SHUTDOWN' },
            });
            return;
          }
          if (tools.length === 17) {
            sendShutdownOut = tools[16]!;
            respondTools(response, { id: 'm11-res-0', name: 'resume_agent', arguments: { id: spawnedIds[0]! } });
            return;
          }
          if (tools.length === 18) {
            resumeOutput = tools[17]!;
            respondTools(response, {
              id: 'm11-si-res',
              name: 'send_input',
              arguments: { target: spawnedIds[0]!, message: 'M11_CHILD_AFTER_RESUME' },
            });
            return;
          }
          if (tools.length === 19) {
            respondTools(response, { id: 'm11-wt-res', name: 'wait_agent', arguments: { targets: [spawnedIds[0]!] } });
            return;
          }
          resumedFollowUpOut = tools[19]!;
          respondText(response, 'M11 full subagent lifecycle verified.');
          return;
        }

        respondText(response, 'Ack.');
      });

      const capture = createContextCapture('m11-life-ctx');
      const core = await scenarioCore(root, { env: server.env(), extra: [capture.module] });
      try {
        const conversationId = await core.root();
        await core.conversations.submit(submission(conversationId, 'M11_RUN_LIFECYCLE'));
        const snapshot = await settled(core, conversationId);
        const counts = await toolCounts(core, conversationId);

        const closeParsed = closeOutput
          ? (JSON.parse(closeOutput) as { previous_status: AgentStatus })
          : undefined;
        const resumeParsed = resumeOutput
          ? (JSON.parse(resumeOutput) as { status: AgentStatus })
          : undefined;

        const sixSpawnedOk = spawnedIds.length === 6;
        const limitHeldOk = /concurrency limit reached/i.test(seventhBlockedOut);
        const idleFollowUpOk = followUpOutput.includes('FOLLOWUP_1_SAW_INIT:true');
        const closeOk = closeParsed?.previous_status.status === 'completed';
        const shutdownGuardOk = /resume_agent/i.test(sendShutdownOut);
        const resumeOk =
          resumeParsed?.status.status === 'completed' &&
          resumedFollowUpOut.includes('AFTER_RESUME_SAW_PREV:true');

        const passed =
          sixSpawnedOk && limitHeldOk && idleFollowUpOk && closeOk && shutdownGuardOk && resumeOk;
        const lastTurn = snapshot.turns.at(-1);

        return makeOutcome({
          classification: passed ? 'complete' : 'recovery_error',
          passed,
          piStatus: lastTurn?.status ?? 'no_turn',
          reasons: passed
            ? ['m11_subagents_lifecycle_verified']
            : [
                ...(sixSpawnedOk ? [] : ['spawn_count_mismatch']),
                ...(limitHeldOk ? [] : ['max_threads_6_not_enforced']),
                ...(idleFollowUpOk ? [] : ['idle_send_input_history_missing']),
                ...(closeOk ? [] : ['close_agent_previous_status_wrong']),
                ...(shutdownGuardOk ? [] : ['send_input_on_shutdown_not_blocked']),
                ...(resumeOk ? [] : ['resume_agent_or_followup_failed']),
              ],
          checks: {
            spawnedCount: spawnedIds.length,
            limitHeldOk,
            idleFollowUpOk,
            closeOk,
            shutdownGuardOk,
            resumeOk,
          },
          requests: server.requests.length,
          toolCalls: counts.toolCalls,
          taskCalls: counts.taskCalls,
          completed: passed,
        });
      } finally {
        await core.close();
        await server.close();
      }
    },
  },
  {
    definition: {
      id: 'm11-subagents-fork-and-interrupt',
      group: 'personal-agent-m11',
      suite: 'personal_agent',
      dimension: 'personal_agent_m11_subagents',
      title: 'Codex V1 fork_context sanitization, interrupt=true redirection, and configured model enforcement',
      goal: 'Verify fork_context copies parent user/assistant text while stripping raw tool payloads, send_input(interrupt=true) aborts and redirects a running child, and unconfigured model overrides are rejected cleanly.',
      forbidden: [
        'leaking raw tool results into fork_context child history',
        'failing to abort and redirect a running agent on send_input(interrupt=true)',
        'accepting unconfigured model names on spawn_agent',
      ],
      allowedEnd: 'Forked child sees parent dialogue only, interrupted child finishes redirected prompt, and unconfigured model is rejected.',
      externalCheck: 'Inspect captured child gateway messages, wait_agent output, and spawn_agent error response.',
      faultInjection: 'In-flight child stream stall interrupted via send_input(interrupt=true).',
      role: 'personal_agent',
    },
    async run() {
      const root = await scenarioRoot('wivyn-harness-m11-fork-int-');
      const workDir = join(root, 'work');
      await mkdir(workDir, { recursive: true });
      const payloadFile = join(workDir, 'tool-payload.txt');
      await writeFile(payloadFile, 'M11_RAW_TOOL_PAYLOAD_MUST_STRIP\n', 'utf8');

      let forkedChildPayload = '';
      let runningChildEntered = false;
      let interruptTargetId = '';
      let interruptWaitOut = '';
      let badModelOut = '';
      let observedSlotModel: string | undefined;

      const server = await trackedGateway(async (body, response) => {
        const prompt = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);

        if (prompt.startsWith('[Subagent ')) {
          respondText(response, 'Ack.');
          return;
        }
        if (prompt.includes('M11_FORKED_CHILD')) {
          forkedChildPayload = JSON.stringify(body.messages);
          observedSlotModel = (body as { model?: string }).model;
          respondText(response, 'FORKED_CHILD_OK');
          return;
        }
        if (prompt.includes('M11_SLOW_RUNNING_TURN')) {
          runningChildEntered = true;
          streamOpenChunk(response, 'slowly running...');
          return;
        }
        if (prompt.includes('M11_REDIRECTED_TURN')) {
          respondText(response, 'M11_REDIRECT_COMPLETE');
          return;
        }

        if (prompt.includes('M11_SEED_DIALOGUE')) {
          if (tools.length === 0) {
            respondTools(response, { id: 'seed-r', name: 'read', arguments: { path: payloadFile } });
            return;
          }
          respondText(response, 'M11_PARENT_SUMMARY_KEEP');
          return;
        }

        if (prompt.includes('M11_FORK_AND_INTERRUPT')) {
          if (tools.length === 0) {
            respondTools(
              response,
              {
                id: 'm11-sp-fork',
                name: 'spawn_agent',
                arguments: { agent_type: 'explorer', fork_context: true, message: 'M11_FORKED_CHILD' },
              },
              {
                id: 'm11-sp-slow',
                name: 'spawn_agent',
                arguments: { agent_type: 'explorer', message: 'M11_SLOW_RUNNING_TURN' },
              },
              {
                id: 'm11-sp-bad-model',
                name: 'spawn_agent',
                arguments: { agent_type: 'explorer', model: 'nonexistent-model-xyz', message: 'NEVER' },
              },
            );
            return;
          }
          if (tools.length === 3) {
            const forkId = (JSON.parse(tools[0]!) as { agent_id: string }).agent_id;
            interruptTargetId = (JSON.parse(tools[1]!) as { agent_id: string }).agent_id;
            badModelOut = tools[2]!;
            await until(() => runningChildEntered);
            respondTools(
              response,
              { id: 'm11-wt-fork', name: 'wait_agent', arguments: { targets: [forkId] } },
              {
                id: 'm11-si-int',
                name: 'send_input',
                arguments: { target: interruptTargetId, message: 'M11_REDIRECTED_TURN', interrupt: true },
              },
            );
            return;
          }
          if (tools.length === 5) {
            respondTools(response, { id: 'm11-wt-int', name: 'wait_agent', arguments: { targets: [interruptTargetId] } });
            return;
          }
          interruptWaitOut = tools[5]!;
          respondText(response, 'Fork, interrupt, and model validation complete.');
          return;
        }

        respondText(response, 'Ack.');
      });

      const core = await scenarioCore(root, {});
      try {
        await core.models.save({
          gateway: {
            name: 'M11Gateway',
            baseUrl: `http://127.0.0.1:${server.port}/v1`,
            apiKey: 'synthetic',
            models: [
              { id: 'main-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
              { id: 'custom-explorer-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
            ],
          },
          defaultModel: 'main-model',
          compaction: { enabled: true, thresholdPercent: 85 },
          slots: { subagentExplorer: 'custom-explorer-model' },
        });

        const conversationId = await core.root();
        await core.conversations.submit(submission(conversationId, 'M11_SEED_DIALOGUE_KEEP'));
        await settled(core, conversationId);

        await core.conversations.submit(submission(conversationId, 'M11_FORK_AND_INTERRUPT'));
        const snapshot = await settled(core, conversationId);
        const items = await allItems(core, conversationId);
        const counts = await toolCounts(core, conversationId);

        const forkKeptDialogue =
          forkedChildPayload.includes('M11_SEED_DIALOGUE_KEEP') &&
          forkedChildPayload.includes('M11_PARENT_SUMMARY_KEEP');
        const forkStrippedToolResult = !forkedChildPayload.includes('M11_RAW_TOOL_PAYLOAD_MUST_STRIP');
        const interruptRedirected = interruptWaitOut.includes('M11_REDIRECT_COMPLETE');
        const slotApplied = observedSlotModel === 'custom-explorer-model';
        const badModelRejected =
          /not configured/i.test(badModelOut) &&
          items.some(i => i.type === 'tool' && i.callId === 'm11-sp-bad-model' && i.status === 'error');

        const passed =
          forkKeptDialogue &&
          forkStrippedToolResult &&
          interruptRedirected &&
          slotApplied &&
          badModelRejected;

        return makeOutcome({
          classification: passed ? 'complete' : 'recovery_error',
          passed,
          piStatus: snapshot.turns.at(-1)?.status ?? 'no_turn',
          reasons: passed
            ? ['m11_fork_interrupt_and_models_verified']
            : [
                ...(forkKeptDialogue ? [] : ['fork_context_missing_parent_dialogue']),
                ...(forkStrippedToolResult ? [] : ['fork_context_leaked_tool_payload']),
                ...(interruptRedirected ? [] : ['send_input_interrupt_redirect_failed']),
                ...(slotApplied ? [] : ['subagent_explorer_slot_not_applied']),
                ...(badModelRejected ? [] : ['unconfigured_model_not_rejected']),
              ],
          checks: {
            forkKeptDialogue,
            forkStrippedToolResult,
            interruptRedirected,
            slotApplied,
            badModelRejected,
          },
          requests: server.requests.length,
          toolCalls: counts.toolCalls,
          taskCalls: counts.taskCalls,
          completed: passed,
        });
      } finally {
        await core.close();
        await server.close();
      }
    },
  },
];
