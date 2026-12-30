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
      id: 'm12-open',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'offline',
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    })}\n\n`,
  );
}

/**
 * Deterministic offline V2 subagent scenarios verifying Codex Multi-Agent V2:
 * path-addressed `spawn_agent`, `send_message` (`QueueOnly`), `followup_task`, `wait_agent`,
 * `interrupt_agent`, `list_agents`, active concurrency limit (`3`), conditional full fork,
 * and model override precedence (`explicit > subagentDefault > parent`).
 */
export const personalAgentSubagentScenarios: readonly HarnessScenario[] = [
  {
    definition: {
      id: 'm11-subagents-lifecycle',
      group: 'personal-agent-m11',
      suite: 'personal_agent',
      dimension: 'personal_agent_m11_subagents',
      title: 'Codex V2 subagent lifecycle: path naming, 3-active limit, QueueOnly send_message, followup_task, and list_agents',
      goal:
        'Spawn 3 active subagents under /root/<task_name>, verify 4th active spawn is blocked, ' +
        'confirm idle agents free active slots, verify send_message stays queued on idle child, ' +
        'and verify followup_task wakes child preserving history and rejects /root.',
      forbidden: [
        'allowing more than 3 active subagents per tree',
        'waking an idle subagent on QueueOnly send_message',
        'losing child conversation history on followup_task',
        'allowing followup_task to target /root',
      ],
      allowedEnd: 'All V2 lifecycle transitions succeed with durable SQLite state, mailbox queuing, and active slot enforcement.',
      externalCheck: 'Inspect spawn_agent paths, concurrency rejection, QueueOnly call count, followup_task history, and list_agents output.',
      faultInjection: 'Controlled child completion barriers verifying 3-active concurrency ceiling and QueueOnly idleness.',
      role: 'personal_agent',
    },
    async run() {
      const root = await scenarioRoot('wivyn-harness-m12-lifecycle-');
      const gates = Array.from({ length: 3 }, () => {
        let release!: () => void;
        const promise = new Promise<void>(resolve => {
          release = resolve;
        });
        return { promise, release, entered: false };
      });
      const spawnedPaths: string[] = [];
      let fourthBlockedOut = '';
      let followupRootErr = '';
      let listAgentsOut = '';
      let child0Calls = 0;
      let child0Turn2Text = '';
      let fourthSpawnOut = '';

      const server = await trackedGateway(async (body, response) => {
        const prompt = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);

        if (prompt.includes('Message Type: FINAL_ANSWER')) {
          respondText(response, 'Ack.');
          return;
        }

        for (let i = 0; i < 3; i++) {
          if (prompt.includes(`V2_CHILD_INIT_${i}`)) {
            if (i === 0) child0Calls++;
            gates[i]!.entered = true;
            await gates[i]!.promise;
            respondText(response, `INIT_OK_${i}`);
            return;
          }
        }
        if (prompt.includes('V2_CHILD_FOLLOWUP_1')) {
          child0Calls++;
          child0Turn2Text = prompt;
          const sawInit = JSON.stringify(body.messages).includes('V2_CHILD_INIT_0');
          const sawQueued = prompt.includes('V2_QUEUED_NOTE_FOR_IDLE');
          respondText(response, `FOLLOWUP_OK:init=${sawInit}:queued=${sawQueued}`);
          return;
        }
        if (prompt.includes('V2_FOURTH_CHILD_OK')) {
          respondText(response, 'FOURTH_DONE');
          return;
        }

        if (prompt.includes('V2_PHASE_1_CONCURRENCY')) {
          if (tools.length === 0) {
            respondTools(
              response,
              { id: 'v2-sp-0', name: 'spawn_agent', arguments: { task_name: 'worker_0', message: 'V2_CHILD_INIT_0' } },
              { id: 'v2-sp-1', name: 'spawn_agent', arguments: { task_name: 'worker_1', message: 'V2_CHILD_INIT_1' } },
              { id: 'v2-sp-2', name: 'spawn_agent', arguments: { task_name: 'worker_2', message: 'V2_CHILD_INIT_2' } },
            );
            return;
          }
          if (tools.length === 3) {
            for (const text of tools) {
              spawnedPaths.push((JSON.parse(text) as { agent_path: string }).agent_path);
            }
            await until(() => gates.every(g => g.entered));
            respondTools(
              response,
              { id: 'v2-sp-3-block', name: 'spawn_agent', arguments: { task_name: 'worker_3', message: 'BLOCKED' } },
              { id: 'v2-ft-root', name: 'followup_task', arguments: { target: '/root', message: 'NO_ROOT' } },
            );
            return;
          }
          fourthBlockedOut = tools[3]!;
          followupRootErr = tools[4]!;
          for (const g of gates) g.release();
          respondText(response, 'Phase 1 concurrency checked.');
          return;
        }

        if (prompt.includes('V2_PHASE_2_SEND_IDLE')) {
          if (tools.length === 0) {
            respondTools(
              response,
              {
                id: 'v2-sm-idle',
                name: 'send_message',
                arguments: { target: 'worker_0', message: 'V2_QUEUED_NOTE_FOR_IDLE' },
              },
              { id: 'v2-sp-3-ok', name: 'spawn_agent', arguments: { task_name: 'worker_3', message: 'V2_FOURTH_CHILD_OK' } },
            );
            return;
          }
          fourthSpawnOut = tools[1]!;
          respondText(response, 'Queued message and spawned 4th agent while 3 idle.');
          return;
        }

        if (prompt.includes('V2_PHASE_3_FOLLOWUP_AND_LIST')) {
          if (tools.length === 0) {
            respondTools(
              response,
              { id: 'v2-ft-0', name: 'followup_task', arguments: { target: '/root/worker_0', message: 'V2_CHILD_FOLLOWUP_1' } },
              { id: 'v2-list', name: 'list_agents', arguments: {} },
            );
            return;
          }
          listAgentsOut = tools[1]!;
          respondText(response, 'V2 lifecycle verified.');
          return;
        }

        respondText(response, 'Ack.');
      });

      const capture = createContextCapture('m12-life-ctx');
      const core = await scenarioCore(root, { env: server.env(), extra: [capture.module] });
      try {
        const conversationId = await core.root();
        await core.conversations.submit(submission(conversationId, 'V2_PHASE_1_CONCURRENCY'));
        await until(
          () => capture.context.use('task').listTasks(conversationId).filter(r => r.status === 'completed').length === 3,
        );
        await settled(core, conversationId);

        const callsBeforeQueueOnly = child0Calls;
        await core.conversations.submit(submission(conversationId, 'V2_PHASE_2_SEND_IDLE'));
        await settled(core, conversationId);
        await new Promise(resolve => setTimeout(resolve, 120));
        const queueOnlyDidNotWake = child0Calls === callsBeforeQueueOnly;

        await core.conversations.submit(submission(conversationId, 'V2_PHASE_3_FOLLOWUP_AND_LIST'));
        await until(() => {
          const rows = capture.context.use('task').listTasks(conversationId);
          const w0 = rows.find(r => r.taskName === 'worker_0');
          const w3 = rows.find(r => r.taskName === 'worker_3');
          return Boolean(w0?.turnCount === 2 && w0?.status === 'completed' && w3?.status === 'completed');
        });
        const snapshot = await settled(core, conversationId);
        const counts = await toolCounts(core, conversationId);

        const worker0 = capture.context.use('task').listTasks(conversationId).find(r => r.taskName === 'worker_0');
        const pathsOk =
          spawnedPaths.length === 3 &&
          spawnedPaths.includes('/root/worker_0') &&
          spawnedPaths.includes('/root/worker_1') &&
          spawnedPaths.includes('/root/worker_2');
        const limitHeldOk = /concurrency limit reached \(3 active subagents\)/i.test(fourthBlockedOut);
        const idleSlotFreedOk = fourthSpawnOut.includes('/root/worker_3');
        const followupRootBlockedOk = /root/i.test(followupRootErr);
        const followupOk =
          worker0?.lastAgentMessage === 'FOLLOWUP_OK:init=true:queued=true' &&
          child0Turn2Text.includes('V2_QUEUED_NOTE_FOR_IDLE');
        const listAgentsOk = listAgentsOut.includes('/root/worker_0') && listAgentsOut.includes('/root/worker_3');

        const passed =
          pathsOk &&
          limitHeldOk &&
          idleSlotFreedOk &&
          queueOnlyDidNotWake &&
          followupRootBlockedOk &&
          followupOk &&
          listAgentsOk;
        const lastTurn = snapshot.turns.at(-1);

        return makeOutcome({
          classification: passed ? 'complete' : 'recovery_error',
          passed,
          piStatus: lastTurn?.status ?? 'no_turn',
          reasons: passed
            ? ['m12_subagents_v2_lifecycle_verified']
            : [
                ...(pathsOk ? [] : ['path_naming_mismatch']),
                ...(limitHeldOk ? [] : ['max_active_3_not_enforced']),
                ...(idleSlotFreedOk ? [] : ['idle_agents_consumed_active_slot']),
                ...(queueOnlyDidNotWake ? [] : ['send_message_woke_idle_agent']),
                ...(followupRootBlockedOk ? [] : ['followup_task_root_not_blocked']),
                ...(followupOk ? [] : ['followup_task_history_or_queued_msg_missing']),
                ...(listAgentsOk ? [] : ['list_agents_missing_paths']),
              ],
          checks: {
            pathsOk,
            limitHeldOk,
            idleSlotFreedOk,
            queueOnlyDidNotWake,
            followupRootBlockedOk,
            followupOk,
            listAgentsOk,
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
      title: 'Codex V2 conditional full fork, interrupt_agent without FINAL_ANSWER, and model override precedence',
      goal:
        'Verify same-model full fork inherits paired tools, cross-model portable fork strips raw ' +
        'tool payloads, interrupt_agent aborts cleanly without emitting FINAL_ANSWER and keeps ' +
        'child reusable, and model overrides follow explicit > subagentDefault > parent while rejecting unknown models.',
      forbidden: [
        'leaking raw tool results across incompatible-model portable fork',
        'emitting FINAL_ANSWER on interrupt_agent',
        'accepting unconfigured model names on spawn_agent',
      ],
      allowedEnd: 'Conditional full fork, interrupt_agent + followup_task reuse, and model overrides all pass.',
      externalCheck: 'Inspect captured child gateway messages, interrupt previous_status, ledger status, and spawn_agent error response.',
      faultInjection: 'In-flight child stream stall interrupted via interrupt_agent and reused via followup_task.',
      role: 'personal_agent',
    },
    async run() {
      const root = await scenarioRoot('wivyn-harness-m12-fork-int-');
      const workDir = join(root, 'work');
      await mkdir(workDir, { recursive: true });
      const payloadFile = join(workDir, 'tool-payload.txt');
      await writeFile(payloadFile, 'M12_PAIRED_TOOL_PAYLOAD_777\n', 'utf8');

      let nativeForkPayload = '';
      let portableForkPayload = '';
      let runningChildEntered = false;
      let interruptToolOut = '';
      let badModelOut = '';
      let observedSlotModel: string | undefined;
      let observedExplicitModel: string | undefined;
      let parentFinalAcksDuringInterrupt = 0;
      let countingInterruptAcks = false;

      const server = await trackedGateway(async (body, response) => {
        const prompt = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);

        if (prompt.includes('Message Type: FINAL_ANSWER')) {
          if (countingInterruptAcks) parentFinalAcksDuringInterrupt++;
          respondText(response, 'Ack.');
          return;
        }
        if (prompt.includes('M12_NATIVE_FORK_CHILD')) {
          nativeForkPayload = JSON.stringify(body.messages);
          observedExplicitModel = (body as { model?: string }).model;
          respondText(response, 'NATIVE_FORK_OK');
          return;
        }
        if (prompt.includes('M12_PORTABLE_FORK_CHILD')) {
          portableForkPayload = JSON.stringify(body.messages);
          observedSlotModel = (body as { model?: string }).model;
          respondText(response, 'PORTABLE_FORK_OK');
          return;
        }
        if (prompt.includes('M12_SLOW_RUNNING_TURN')) {
          runningChildEntered = true;
          streamOpenChunk(response, 'slowly running...');
          return;
        }
        if (prompt.includes('M12_REUSED_AFTER_INTERRUPT')) {
          respondText(response, 'M12_REUSE_COMPLETE');
          return;
        }

        if (prompt.includes('M12_SEED_DIALOGUE')) {
          if (tools.length === 0) {
            respondTools(response, { id: 'seed-r', name: 'read', arguments: { path: payloadFile } });
            return;
          }
          respondText(response, 'M12_PARENT_SUMMARY_KEEP');
          return;
        }

        if (prompt.includes('M12_FORK_AND_MODELS')) {
          if (tools.length === 0) {
            respondTools(
              response,
              {
                id: 'm12-sp-native',
                name: 'spawn_agent',
                arguments: {
                  task_name: 'native_fork',
                  model: 'main-model',
                  fork_turns: 'all',
                  message: 'M12_NATIVE_FORK_CHILD',
                },
              },
              {
                id: 'm12-sp-portable',
                name: 'spawn_agent',
                arguments: {
                  task_name: 'portable_fork',
                  fork_turns: 'all',
                  message: 'M12_PORTABLE_FORK_CHILD',
                },
              },
              {
                id: 'm12-sp-bad-model',
                name: 'spawn_agent',
                arguments: {
                  task_name: 'bad_model_child',
                  model: 'nonexistent-model-xyz',
                  message: 'NEVER',
                },
              },
            );
            return;
          }
          badModelOut = tools[2]!;
          respondText(response, 'Spawned fork and model checks.');
          return;
        }

        if (prompt.includes('M12_INTERRUPT_PHASE')) {
          if (tools.length === 0) {
            respondTools(response, {
              id: 'm12-sp-slow',
              name: 'spawn_agent',
              arguments: { task_name: 'slow_worker', message: 'M12_SLOW_RUNNING_TURN' },
            });
            return;
          }
          if (tools.length === 1) {
            await until(() => runningChildEntered);
            countingInterruptAcks = true;
            respondTools(response, {
              id: 'm12-int',
              name: 'interrupt_agent',
              arguments: { target: 'slow_worker' },
            });
            return;
          }
          interruptToolOut = tools[1]!;
          respondText(response, 'Interrupted slow_worker.');
          return;
        }

        if (prompt.includes('M12_REUSE_PHASE')) {
          if (tools.length === 0) {
            respondTools(response, {
              id: 'm12-ft-reuse',
              name: 'followup_task',
              arguments: { target: 'slow_worker', message: 'M12_REUSED_AFTER_INTERRUPT' },
            });
            return;
          }
          respondText(response, 'Reused slow_worker.');
          return;
        }

        respondText(response, 'Ack.');
      });

      const capture = createContextCapture('m12-fork-ctx');
      const core = await scenarioCore(root, { extra: [capture.module] });
      try {
        await core.models.save({
          gateway: {
            name: 'M12Gateway',
            baseUrl: `http://127.0.0.1:${server.port}/v1`,
            apiKey: 'synthetic',
            models: [
              { id: 'main-model', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
              { id: 'custom-subagent-default', contextWindow: 64_000, maxTokens: 4_096, reasoning: false, images: false },
            ],
          },
          defaultModel: 'main-model',
          compaction: { enabled: true, thresholdPercent: 85 },
          slots: { subagentDefault: 'custom-subagent-default' },
        });

        const conversationId = await core.root();
        await core.conversations.submit(submission(conversationId, 'M12_SEED_DIALOGUE_KEEP'));
        await settled(core, conversationId);

        await core.conversations.submit(submission(conversationId, 'M12_FORK_AND_MODELS'));
        await until(
          () =>
            capture.context
              .use('task')
              .listTasks(conversationId)
              .filter(r => r.status === 'completed' && r.reportedAt !== null).length === 2,
        );
        await settled(core, conversationId);

        await core.conversations.submit(submission(conversationId, 'M12_INTERRUPT_PHASE'));
        await settled(core, conversationId);
        await new Promise(resolve => setTimeout(resolve, 120));
        const noFinalAnswerOnInterrupt = parentFinalAcksDuringInterrupt === 0;
        countingInterruptAcks = false;

        await core.conversations.submit(submission(conversationId, 'M12_REUSE_PHASE'));
        await until(() => {
          const row = capture.context.use('task').listTasks(conversationId).find(r => r.taskName === 'slow_worker');
          return Boolean(row && row.status === 'completed' && row.lastAgentMessage === 'M12_REUSE_COMPLETE');
        });
        const snapshot = await settled(core, conversationId);
        const items = await allItems(core, conversationId);
        const counts = await toolCounts(core, conversationId);

        const nativeForkOk =
          nativeForkPayload.includes('M12_SEED_DIALOGUE_KEEP') &&
          nativeForkPayload.includes('M12_PARENT_SUMMARY_KEEP') &&
          nativeForkPayload.includes('M12_PAIRED_TOOL_PAYLOAD_777');
        const portableForkOk =
          portableForkPayload.includes('M12_SEED_DIALOGUE_KEEP') &&
          portableForkPayload.includes('M12_PARENT_SUMMARY_KEEP') &&
          !portableForkPayload.includes('M12_PAIRED_TOOL_PAYLOAD_777');
        const interruptParsed = interruptToolOut
          ? (JSON.parse(interruptToolOut) as { previous_status: AgentStatus })
          : undefined;
        const interruptAndReuseOk =
          interruptParsed?.previous_status.status === 'running' && noFinalAnswerOnInterrupt;
        const modelsPrecedenceOk =
          observedExplicitModel === 'main-model' && observedSlotModel === 'custom-subagent-default';
        const badModelRejected =
          /not configured/i.test(badModelOut) &&
          items.some(i => i.type === 'tool' && i.callId === 'm12-sp-bad-model' && i.status === 'error');

        const passed =
          nativeForkOk &&
          portableForkOk &&
          interruptAndReuseOk &&
          modelsPrecedenceOk &&
          badModelRejected;

        return makeOutcome({
          classification: passed ? 'complete' : 'recovery_error',
          passed,
          piStatus: snapshot.turns.at(-1)?.status ?? 'no_turn',
          reasons: passed
            ? ['m12_fork_interrupt_and_models_verified']
            : [
                ...(nativeForkOk ? [] : ['native_full_fork_missing_history_or_tools']),
                ...(portableForkOk ? [] : ['portable_fork_failed_sanitization']),
                ...(interruptAndReuseOk ? [] : ['interrupt_agent_or_reuse_failed']),
                ...(modelsPrecedenceOk ? [] : ['model_override_precedence_failed']),
                ...(badModelRejected ? [] : ['unconfigured_model_not_rejected']),
              ],
          checks: {
            nativeForkOk,
            portableForkOk,
            interruptAndReuseOk,
            noFinalAnswerOnInterrupt,
            modelsPrecedenceOk,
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
