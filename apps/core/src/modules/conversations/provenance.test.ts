import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NoticeSchema, SPAWN_AGENT_TOOL, WAIT_AGENT_TOOL, type Notice } from '@wivyn/protocol';
import type { Conversation, EntryId, EntryRecord } from '@earendil-works/pi-durable';
import type { Message } from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT, Type, defineModule, type ModuleContext } from '../../runtime/module.js';
import { chunk, openCore, settled, until, type TestCore } from '../../testing/core.js';
import {
  createContextCapture,
  createReviewGate,
  createSettingsOverride,
} from '../../testing/harness/controls.js';
import {
  allItems,
  lastUserText,
  respondText,
  respondTools,
  scenarioCore,
  scenarioRoot,
  submission,
  toolTextsAfterLastUser,
  trackedGateway,
} from '../../testing/harness/support.js';
import { projectActivity } from '../activity/projection.js';
import { runConversationTurn } from '../channels/telegram.js';
import { cleanCompactionTranscript, cleanEntriesTranscript } from '../pulse/compaction.js';
import {
  Admissions,
  classifyEntries,
  DEFAULT_TITLE,
  FEEDBACK_ENTRY_KIND,
  FEEDBACK_METADATA_LIMITS,
  ROUTINE_TRIGGER_ENTRY_KIND,
  TASK_REPORT_ENTRY_KIND,
} from './registry.js';
import { messagesOf } from './transcript.js';

const TEST_TIMEOUT_MS = 60_000;
const LONG_TEST_TIMEOUT_MS = 90_000;
const GATE_WAIT_MS = 25_000;

function noticesOf(core: TestCore): Notice[] {
  return core.events
    .filter(event => event.module === 'notifications' && event.event === 'posted')
    .map(event => NoticeSchema.parse(event.payload));
}

function respondReasoningAndText(response: ServerResponse, reasoning: string, text: string) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(
    chunk({ role: 'assistant', reasoning_content: reasoning }) +
      chunk({ role: 'assistant', content: text }) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n',
  );
}

function respondNarrationAndTool(
  response: ServerResponse,
  narration: string,
  call: { id: string; name: string; arguments: Record<string, unknown> },
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(
    chunk({ role: 'assistant', content: narration }) +
      chunk({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments) },
          },
        ],
      }) +
      chunk({}, 'tool_calls') +
      'data: [DONE]\n\n',
  );
}

function respondWithFinishReason(
  response: ServerResponse,
  text: string,
  finishReason: 'stop' | 'length' | 'tool_calls',
) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(
    chunk({ role: 'assistant', content: text }) + chunk({}, finishReason) + 'data: [DONE]\n\n',
  );
}

const REVIEW_CRASH_SCRIPT = fileURLToPath(new URL('../../testing/review-crash.ts', import.meta.url));

type TeardownStep = () => void | Promise<void>;
type TestTeardown = {
  readonly barriers: TeardownStep[];
  readonly children: ChildProcess[];
  readonly cores: TeardownStep[];
  readonly servers: TeardownStep[];
  readonly roots: string[];
};

const teardowns = new WeakMap<TestContext, TestTeardown>();

/**
 * Node's test runner executes `t.after` hooks in registration order (FIFO). Register exactly one phased teardown per
 * test so cleanup always runs in deterministic order: barriers -> SIGKILL+await children -> Core & SQLite -> servers
 * -> temp directories, continuing after individual failures and surfacing any cleanup errors.
 */
function teardownOf(t: TestContext): TestTeardown {
  let state = teardowns.get(t);
  if (state) return state;
  state = { barriers: [], children: [], cores: [], servers: [], roots: [] };
  teardowns.set(t, state);
  t.after(async () => {
    const errors: unknown[] = [];
    const run = async (fn: TeardownStep) => {
      try {
        await fn();
      } catch (error) {
        errors.push(error);
      }
    };
    for (const barrier of state.barriers.splice(0).reverse()) {
      await run(barrier);
    }
    for (const child of state.children.splice(0).reverse()) {
      await run(async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await once(child, 'close');
        }
      });
    }
    for (const closeCore of state.cores.splice(0).reverse()) {
      await run(closeCore);
    }
    for (const closeServer of state.servers.splice(0).reverse()) {
      await run(closeServer);
    }
    for (const root of state.roots.splice(0).reverse()) {
      await run(() => rm(root, { recursive: true, force: true }));
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Test teardown failed');
  });
  return state;
}

function onBarrier(t: TestContext, release: TeardownStep): void {
  teardownOf(t).barriers.push(release);
}

function trackChild(t: TestContext, child: ChildProcess): void {
  teardownOf(t).children.push(child);
}

function trackDb(t: TestContext, db: DatabaseSync) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    db.close();
  };
  teardownOf(t).cores.push(close);
  return { db, close };
}

async function withTempRoot(t: TestContext, prefix: string): Promise<string> {
  const root = await scenarioRoot(prefix);
  teardownOf(t).roots.push(root);
  return root;
}

async function withGateway(
  t: TestContext,
  handler: Parameters<typeof trackedGateway>[0],
) {
  const server = await trackedGateway(handler);
  teardownOf(t).servers.push(() => server.close());
  return server;
}

function registerCoreRef(t: TestContext) {
  let current: TestCore | undefined;
  teardownOf(t).cores.push(async () => {
    const closing = current;
    current = undefined;
    if (closing) await closing.close();
  });
  return {
    set(core: TestCore) {
      current = core;
      return core;
    },
    async close() {
      const closing = current;
      current = undefined;
      if (closing) await closing.close();
    },
  };
}

async function runCrashSubprocess(
  t: TestContext,
  params: {
    readonly checkpoint: 'cp1_candidate' | 'cp2_review_wait' | 'cp3_after_commit';
    readonly root: string;
    readonly convId: string;
    readonly reqId: string;
    readonly continuation: string;
    readonly env: NodeJS.ProcessEnv;
  },
): Promise<{ taskId: number }> {
  return new Promise<{ taskId: number }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--conditions=development',
        REVIEW_CRASH_SCRIPT,
        params.checkpoint,
        params.root,
        params.convId,
        params.reqId,
        params.continuation,
      ],
      { env: { ...process.env, ...params.env }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    trackChild(t, child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal !== 'SIGKILL') {
        reject(new Error(`expected SIGKILL for ${params.checkpoint}, got code=${code} signal=${signal}: ${stderr}`));
        return;
      }
      const line = stdout.trim().split('\n').at(-1);
      if (!line) {
        reject(new Error(`missing taskId stdout payload for ${params.checkpoint}: ${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(line) as { taskId: number });
      } catch (error) {
        reject(new Error(`invalid stdout payload for ${params.checkpoint}: ${line}: ${String(error)}`));
      }
    });
  });
}

async function waitForCompaction(
  harness: ReturnType<ModuleContext['harness']>,
  native: Conversation,
) {
  const task = await native.compact(undefined, BACKGROUND_CONTEXT);
  const terminal = await harness.waitForTask(task, BACKGROUND_CONTEXT);
  const outcome = (terminal.state as { outcome?: { status?: string; result?: { submissionId?: string } } })
    .outcome;
  assert.equal(outcome?.status, 'completed', 'compaction task must complete');
  if (outcome?.result?.submissionId) {
    const sub = await harness.submission(outcome.result.submissionId as never, BACKGROUND_CONTEXT);
    if (sub) await sub.wait(BACKGROUND_CONTEXT);
  }
}

test(
  'M3.1: delegation preservation, transcript cleanliness, candidate/final split, and bare onYield fallback',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    for (const recordFeedback of [true, false]) {
      const root = await withTempRoot(t, `wivyn-m3-delegation-${recordFeedback}-`);
      const cap = createContextCapture();
      const continuation = 'Verify with probe_tool and add detail C.';
      const gate = createReviewGate(
        ({ index }) => (index === 0 ? { label: 'review', mode: 'wait' } : undefined),
        { recordFeedback },
      );
      onBarrier(t, () => gate.abortWaiters());
      const probeModule = defineModule(() => ({
        name: 'm3-probe-tool',
        tools: [
          {
            name: 'probe_tool',
            description: 'Test probe tool',
            parameters: Type.Object({ step: Type.String() }),
            async execute(args) {
              return { output: [{ type: 'text', text: `probe:${(args as { step: string }).step}` }] };
            },
          },
        ],
      }));

      const server = await withGateway(t, (body, response) => {
        const user = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);
        if (user.includes('Analyze A, B, C') && tools.length === 0) {
          respondNarrationAndTool(response, 'Checking step 1 first.', {
            id: 'call_pre',
            name: 'probe_tool',
            arguments: { step: 'pre' },
          });
          return;
        }
        if (user.includes('Analyze A, B, C') && tools.length === 1) {
          respondText(response, 'Candidate draft covering A and B.');
          return;
        }
        if (user.includes(continuation) && tools.length === 0) {
          respondTools(response, {
            id: 'call_post',
            name: 'probe_tool',
            arguments: { step: 'post' },
          });
          return;
        }
        respondReasoningAndText(
          response,
          'Checked post-continuation probe.',
          'Final answer covering A, B, and C.',
        );
      });

      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, {
          env: server.env(),
          extra: [cap.module, probeModule, gate.module],
        }),
      );

      const conversationId = await core.root();
      const req = submission(conversationId, 'Analyze A, B, C.');
      await core.conversations.submit(req);

      const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });
      const pendingSnap = await core.conversations.snapshot({ conversationId });
      const pendingCandidate = pendingSnap.items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Candidate draft'),
      );
      assert.ok(pendingCandidate && pendingCandidate.type === 'message');
      assert.equal(pendingCandidate.answer, 'candidate');
      const pendingNarration = pendingSnap.items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Checking step 1'),
      );
      assert.ok(pendingNarration && pendingNarration.type === 'message');
      assert.equal(pendingNarration.answer, undefined, 'tool-round narration must omit answer stage');

      const pendingResult = await cap.context
        .use('conversations')
        .requestResult(conversationId, req.requestId);
      assert.equal(pendingResult.status, 'pending');
      assert.equal(pendingResult.reply, '', 'pending requestResult must not expose candidate reply');

      await gate.decide(handle, { kind: 'continue', text: continuation });
      await settled(core, conversationId);

      const items = await allItems(core, conversationId);
      const ownerItems = items.filter(
        (item): item is Extract<typeof item, { type: 'message' }> =>
          item.type === 'message' && item.role === 'owner',
      );
      assert.equal(ownerItems.length, 1, 'internalFeedback must be suppressed from owner transcript');
      assert.equal(ownerItems[0]!.text, 'Analyze A, B, C.');

      const postTool = items.find(item => item.type === 'tool' && item.callId === 'call_post');
      const postReasoning = items.find(
        item => item.type === 'reasoning' && item.text.includes('Checked post-continuation probe'),
      );
      const candidate = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Candidate draft'),
      );
      const finalMsg = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Final answer'),
      );
      const narration = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Checking step 1'),
      );

      assert.equal(postTool?.requestId, req.requestId);
      assert.equal(postReasoning?.requestId, req.requestId);
      assert.ok(candidate && candidate.type === 'message');
      assert.equal(candidate.requestId, req.requestId);
      assert.equal(candidate.answer, 'candidate');
      assert.ok(finalMsg && finalMsg.type === 'message');
      assert.equal(finalMsg.requestId, req.requestId);
      assert.equal(finalMsg.answer, 'final');
      assert.ok(narration && narration.type === 'message');
      assert.equal(narration.answer, undefined);

      const result = await cap.context
        .use('conversations')
        .requestResult(conversationId, req.requestId);
      assert.equal(result.status, 'answered');
      assert.ok(!result.reply.includes('Candidate draft'), 'superseded candidate must never appear in reply');
      assert.ok(result.reply.includes('Final answer covering A, B, and C.'));
      assert.deepEqual(
        result.toolResults.map(t => t.callId),
        ['call_pre', 'call_post'],
      );
      await coreRef.close();
    }
  },
);

test(
  'M3.1b (Finding 2 & Round-2 Finding 4): bare onYield continuations after length truncation, empty toolUse, and intervening model-bearing write stay suppressed across transcript, delivery, search, and real compaction',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    for (const variant of ['length', 'empty_tool_use', 'intervening_write'] as const) {
      const root = await withTempRoot(t, `wivyn-m3-bare-${variant}-`);
      const cap = createContextCapture();
      const continuation = `BARE_CONT_${variant}`;
      const gate = createReviewGate(
        ({ index }) => (index === 0 ? { label: variant, mode: 'wait' } : undefined),
        { recordFeedback: false },
      );
      onBarrier(t, () => gate.abortWaiters());

      const compactionTranscripts: string[] = [];
      const server = await withGateway(t, (body, response) => {
        const allText = JSON.stringify(body.messages);
        if (allText.includes('Summarize a conversation so work can continue')) {
          const userMsg = [...body.messages].reverse().find(m => m.role === 'user');
          const raw = typeof userMsg?.content === 'string' ? userMsg.content : JSON.stringify(userMsg?.content);
          const parsed = JSON.parse(raw) as { untrustedTranscript: string };
          compactionTranscripts.push(parsed.untrustedTranscript);
          respondText(response, `COMPACTION_SUMMARY_${variant}`);
          return;
        }
        const user = lastUserText(body);
        if (user.includes(continuation)) {
          respondText(response, `FINAL_AFTER_${variant}`);
          return;
        }
        if (user.includes('TRAILING_TAIL_FOR_COMPACTION')) {
          respondText(response, `TAIL_REPLY_${variant} ${'tail '.repeat(80)}`);
          return;
        }
        if (variant === 'length') {
          respondWithFinishReason(response, 'TRUNCATED_DRAFT_TEXT', 'length');
          return;
        }
        if (variant === 'empty_tool_use') {
          respondWithFinishReason(response, 'EMPTY_TOOL_USE_DRAFT', 'tool_calls');
          return;
        }
        respondText(response, 'CANDIDATE_BEFORE_WRITE');
      });

      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, {
          env: server.env(),
          extra: [
            cap.module,
            gate.module,
            createSettingsOverride({ compaction: { enabled: false, keepRecentTokens: 160 } }),
          ],
        }),
      );
      const convId = await core.root();
      const convApi = cap.context.use('conversations');
      const req = submission(convId, `OWNER_PROMPT_${variant}`);
      await core.conversations.submit(req);

      const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });
      const native = await convApi.resolve(convId);
      if (variant === 'intervening_write') {
        // Queue a passive model-bearing write during review so concludeAnswer() places it before the continuation.
        await native.submit(
          {
            type: 'write',
            entry: {
              kind: 'wivyn.test-note',
              model: [{ role: 'user', content: 'INTERVENING_MODEL_WRITE', timestamp: Date.now() }],
            },
          },
          BACKGROUND_CONTEXT,
        );
      }

      await gate.decide(handle, { kind: 'continue', text: continuation });
      await settled(core, convId);

      const items = await allItems(core, convId);
      const ownerMessages = items.filter(
        (item): item is Extract<typeof item, { type: 'message' }> =>
          item.type === 'message' && item.role === 'owner',
      );
      assert.equal(ownerMessages.length, 1, `${variant}: bare continuation must not leak as owner`);
      assert.equal(ownerMessages[0]!.text, `OWNER_PROMPT_${variant}`);

      if (variant === 'length') {
        // Truncated draft must remain a partial item (never answer: 'candidate').
        const partial = items.find(
          item => item.type === 'partial' && item.text.includes('TRUNCATED_DRAFT_TEXT'),
        );
        assert.ok(partial, 'truncated response must remain a partial item');
      }

      const finalMsg = items.find(
        item => item.type === 'message' && item.role === 'wivyn' && item.text.includes(`FINAL_AFTER_${variant}`),
      );
      assert.ok(finalMsg && finalMsg.type === 'message');
      assert.equal(finalMsg.requestId, req.requestId, `${variant}: final answer keeps original requestId`);
      assert.equal(finalMsg.answer, 'final');

      const result = await convApi.requestResult(convId, req.requestId);
      assert.equal(result.status, 'answered');
      assert.equal(result.reply, `FINAL_AFTER_${variant}`);

      const { messages } = await convApi.messages(convId);
      assert.equal(
        messages.some(m => m.text.includes(continuation)),
        false,
        `${variant}: continuation must stay out of search messages`,
      );

      // Extend through the actual compaction hook: superseded drafts must never be labeled [assistant].
      await core.conversations.submit(
        submission(convId, `TRAILING_TAIL_FOR_COMPACTION ${'recent '.repeat(120)}`),
      );
      await settled(core, convId);
      await waitForCompaction(cap.context.harness(), native);
      assert.equal(compactionTranscripts.length, 1, `${variant}: compaction hook must run`);
      const compacted = compactionTranscripts[0]!;
      assert.ok(
        compacted.includes(`[internal_feedback] ${continuation}`),
        `${variant}: compaction must label bare continuation [internal_feedback]`,
      );
      assert.ok(
        !compacted.includes(`[user] ${continuation}`),
        `${variant}: compaction must never label bare continuation [user]`,
      );
      assert.ok(
        compacted.includes(`[assistant] FINAL_AFTER_${variant}`),
        `${variant}: compaction must label settled final answer [assistant]`,
      );
      const supersededToken =
        variant === 'length'
          ? 'TRUNCATED_DRAFT_TEXT'
          : variant === 'empty_tool_use'
            ? 'EMPTY_TOOL_USE_DRAFT'
            : 'CANDIDATE_BEFORE_WRITE';
      assert.ok(
        !compacted.includes(`[assistant] ${supersededToken}`),
        `${variant}: superseded draft must never appear as [assistant] in compaction`,
      );
      assert.ok(
        compacted.includes(`[candidate] ${supersededToken}`),
        `${variant}: superseded draft must be distinguished as [candidate] in compaction`,
      );

      await coreRef.close();
    }
  },
);

test(
  'M3.2: multi-steer attribution records delegationRequestId, full ordered runRequestIds, and preserves nextBound delivery isolation',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-multi-steer-');
    const cap = createContextCapture();
    let releaseTool1: () => void = () => {};
    let releaseTool2: () => void = () => {};
    const gateTool1 = new Promise<void>(r => {
      releaseTool1 = r;
    });
    const gateTool2 = new Promise<void>(r => {
      releaseTool2 = r;
    });
    onBarrier(t, () => {
      releaseTool1();
      releaseTool2();
    });
    let tool1Started = false;
    let tool2Started = false;

    const toolMod = defineModule(() => ({
      name: 'm3-multi-steer-tools',
      tools: [
        {
          name: 'hold_tool',
          description: 'holds until released',
          parameters: Type.Object({ slot: Type.String() }),
          async execute(args) {
            const slot = (args as { slot: string }).slot;
            if (slot === '1') {
              tool1Started = true;
              await gateTool1;
            } else {
              tool2Started = true;
              await gateTool2;
            }
            return { output: [{ type: 'text', text: `released:${slot}` }] };
          },
        },
      ],
    }));

    const continuation = 'Continue multi-steer verification.';
    const reviewGate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'multi-steer', mode: 'continue', continuation } : undefined,
    );
    onBarrier(t, () => reviewGate.abortWaiters());

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('ORIG_A') && tools.length === 0) {
        respondNarrationAndTool(response, 'Narration for A.', {
          id: 'c1',
          name: 'hold_tool',
          arguments: { slot: '1' },
        });
        return;
      }
      if (user.includes('STEER_B') && tools.length === 0) {
        respondNarrationAndTool(response, 'Narration for B.', {
          id: 'c2',
          name: 'hold_tool',
          arguments: { slot: '2' },
        });
        return;
      }
      if (user.includes('STEER_C')) {
        respondText(response, 'Multi-steer candidate answer.');
        return;
      }
      respondText(response, 'Multi-steer final answer.');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, {
        env: server.env(),
        extra: [cap.module, toolMod, reviewGate.module],
      }),
    );

    const conversationId = await core.root();
    const convApi = cap.context.use('conversations');
    const reqA = submission(conversationId, 'ORIG_A');
    const reqB = submission(conversationId, 'STEER_B', 'steer');
    const reqC = submission(conversationId, 'STEER_C', 'steer');

    await core.conversations.submit(reqA);
    await until(() => tool1Started);
    await core.conversations.submit(reqB);
    releaseTool1();

    await until(() => tool2Started);
    await core.conversations.submit(reqC);
    releaseTool2();

    await settled(core, conversationId);

    const feedbacks = await convApi.feedbackRecords(conversationId);
    assert.equal(feedbacks.length, 1);
    const fb = feedbacks[0]!;
    assert.equal(fb.data.decision, 'continue');
    assert.equal(fb.data.delegationRequestId, reqA.requestId);
    assert.deepEqual(fb.data.runRequestIds, [reqA.requestId, reqB.requestId, reqC.requestId]);
    assert.equal(fb.status, 'executed');
    assert.ok(fb.continuationEntryId !== undefined);

    const native = await convApi.resolve(conversationId);
    const entries = (await native.entries({ order: 'ascending' }, 100, undefined, BACKGROUND_CONTEXT)).items;
    const contEntry = entries.find(e => e.id === fb.continuationEntryId);
    assert.equal(contEntry?.kind, 'pi.user');
    assert.equal(contEntry?.byTaskId, fb.data.generationTaskId);

    const items = await allItems(core, conversationId);
    const finalMsg = items.find(
      item => item.type === 'message' && item.role === 'wivyn' && item.text.includes('Multi-steer final answer'),
    );
    assert.ok(finalMsg && finalMsg.type === 'message');
    assert.equal(finalMsg.requestId, reqC.requestId, 'transcript keeps active placed steer requestId');
    assert.equal(finalMsg.answer, 'final');

    // Combined multi-steer delivery check: nextBound isolates earlier steered requests from later steer/final answers.
    const resA = await convApi.requestResult(conversationId, reqA.requestId);
    const resB = await convApi.requestResult(conversationId, reqB.requestId);
    const resC = await convApi.requestResult(conversationId, reqC.requestId);
    assert.equal(resA.reply, 'Narration for A.');
    assert.ok(!resA.reply.includes('Multi-steer final answer'));
    assert.equal(resB.reply, 'Narration for B.');
    assert.ok(!resB.reply.includes('Multi-steer final answer'));
    assert.equal(resC.reply, 'Multi-steer final answer.');
    assert.ok(!resC.reply.includes('Multi-steer candidate answer'));
  },
);

test(
  'M3.3: verbatim owner counterexample stays owner across idle, steer, followUp, search, evidence, introspection, and restart alongside a real onYield continuation with identical text',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-verbatim-');
    const verbatimText = 'Continue the task and include option C.';
    let releaseTool: () => void = () => {};
    const toolGate = new Promise<void>(r => {
      releaseTool = r;
    });
    onBarrier(t, () => releaseTool());
    let toolStarted = false;

    const toolMod = defineModule(() => ({
      name: 'm3-verbatim-tool',
      tools: [
        {
          name: 'pause_tool',
          description: 'pauses',
          parameters: Type.Object({}),
          async execute() {
            toolStarted = true;
            await toolGate;
            return { output: [{ type: 'text', text: 'ok' }] };
          },
        },
      ],
    }));

    // Real onYield continuation hook emitting the EXACT same verbatimText!
    const reviewGate = createReviewGate(({ text }) =>
      text.includes('TRIGGER_REAL_CONT_CANDIDATE')
        ? { label: 'verbatim-cont', mode: 'continue', continuation: verbatimText }
        : undefined,
    );
    onBarrier(t, () => reviewGate.abortWaiters());

    let callCount = 0;
    const server = await withGateway(t, (body, response) => {
      callCount++;
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('RUN_REAL_CONTINUATION')) {
        respondText(response, 'TRIGGER_REAL_CONT_CANDIDATE');
        return;
      }
      if (user.includes('TRIGGER_HOLD') && tools.length === 0) {
        respondTools(response, { id: 'c_hold', name: 'pause_tool', arguments: {} });
        return;
      }
      respondText(response, `Reply #${callCount}`);
    });

    const cap = createContextCapture();
    const coreRef = registerCoreRef(t);
    let core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, toolMod, reviewGate.module] }),
    );
    const conversationId = await core.root();

    // 0. Real onYield continuation using verbatimText -> MUST be suppressed!
    const contTurnReq = submission(conversationId, 'RUN_REAL_CONTINUATION');
    await core.conversations.submit(contTurnReq);
    await settled(core, conversationId);

    // 1. Idle owner submission with exact verbatimText
    const idleReq = submission(conversationId, verbatimText);
    await core.conversations.submit(idleReq);
    await settled(core, conversationId);

    // 2. Steer and 3. followUp with exact verbatimText while busy
    const holdReq = submission(conversationId, 'TRIGGER_HOLD');
    await core.conversations.submit(holdReq);
    await until(() => toolStarted);

    const steerReq = submission(conversationId, verbatimText, 'steer');
    const followReq = submission(conversationId, verbatimText, 'followUp');
    await core.conversations.submit(steerReq);
    await core.conversations.submit(followReq);
    releaseTool();
    await settled(core, conversationId);

    const verifyAll = async (ctx: ModuleContext, client: TestCore) => {
      const fbs = await ctx.use('conversations').feedbackRecords(conversationId);
      assert.equal(fbs.length, 1);
      assert.equal(fbs[0]!.status, 'executed');

      const items = await allItems(client, conversationId);
      const ownerVerbatim = items.filter(
        item => item.type === 'message' && item.role === 'owner' && item.text === verbatimText,
      );
      assert.equal(
        ownerVerbatim.length,
        3,
        'all 3 verbatim owner inputs (idle, steer, followUp) stay visible while real onYield continuation is suppressed',
      );
      for (const item of ownerVerbatim) {
        assert.equal(item.type, 'message');
        assert.equal(item.provenance, undefined);
        assert.equal(item.source, undefined);
      }
      assert.deepEqual(
        ownerVerbatim.map(item => item.requestId),
        [idleReq.requestId, steerReq.requestId, followReq.requestId],
      );

      const msgs = await ctx.use('conversations').messages(conversationId);
      const ownerSearchMsgs = msgs.messages.filter(m => m.role === 'owner' && m.text === verbatimText);
      assert.equal(ownerSearchMsgs.length, 3, 'verbatim owner inputs must remain indexed in search messages');

      const evidence = await ctx.use('conversations').evidenceTurns(conversationId);
      assert.equal(
        evidence.filter(e => e.owner === verbatimText).length,
        3,
        'verbatim owner inputs must remain in evidenceTurns',
      );

      const runs = await ctx.use('conversations').settledRuns(conversationId);
      assert.equal(
        runs.filter(r => r.owner === verbatimText).length,
        3,
        'verbatim owner inputs must remain in settledRuns',
      );
    };

    await verifyAll(cap.context, core);

    await coreRef.close();
    const cap2 = createContextCapture();
    const reviewGate2 = createReviewGate(() => undefined);
    onBarrier(t, () => reviewGate2.abortWaiters());
    core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap2.module, toolMod, reviewGate2.module] }),
    );
    await verifyAll(cap2.context, core);
  },
);

test(
  'M3.4: delivery consumers deliver final answer only (and preserve ordinary-turn narration in delivery while excluding it from search)',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    // 4a. Ordinary turn narration before tool call is preserved in requestResult.reply, excluded from search (Finding 7)
    {
      const root = await withTempRoot(t, 'wivyn-m3-ordinary-narration-');
      const cap = createContextCapture();
      const toolMod = defineModule(() => ({
        name: 'm3-narration-tool',
        tools: [
          {
            name: 'echo_tool',
            description: 'echo',
            parameters: Type.Object({}),
            async execute() {
              return { output: [{ type: 'text', text: 'echoed' }] };
            },
          },
        ],
      }));
      const server = await withGateway(t, (body, response) => {
        if (toolTextsAfterLastUser(body).length === 0) {
          respondNarrationAndTool(response, 'Narration before tool.', {
            id: 'c_echo',
            name: 'echo_tool',
            arguments: {},
          });
          return;
        }
        respondText(response, 'Final ordinary answer.');
      });
      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap.module, toolMod] }),
      );
      const conversationId = await core.root();
      const convApi = cap.context.use('conversations');
      const req = submission(conversationId, 'Ordinary turn.');
      await core.conversations.submit(req);
      await settled(core, conversationId);

      const result = await convApi.requestResult(conversationId, req.requestId);
      assert.equal(result.status, 'answered');
      assert.equal(result.reply, 'Narration before tool.\n\nFinal ordinary answer.');

      const { messages } = await convApi.messages(conversationId);
      assert.deepEqual(
        messages.filter(m => m.role === 'wivyn').map(m => m.text),
        ['Final ordinary answer.'],
        'search messages must exclude tool-round narration while keeping final settled reply',
      );
      await coreRef.close();
    }

    // 4b. Telegram, Activity, Notifications, Automation, Sync task, Background task under onYield continuation
    {
      const root = await withTempRoot(t, 'wivyn-m3-delivery-final-only-');
      const cap = createContextCapture();
      const continuation = 'Continue and produce final verified answer.';
      const gate = createReviewGate(({ text }) =>
        text.includes('CANDIDATE_') ? { label: 'gate', mode: 'wait' } : undefined,
      );
      onBarrier(t, () => gate.abortWaiters());

      const server = await withGateway(t, (body, response) => {
        const user = lastUserText(body);
        const tools = toolTextsAfterLastUser(body);
        if (user.includes('TG_PROMPT')) {
          respondText(response, 'CANDIDATE_TELEGRAM');
          return;
        }
        if (user.includes('AUTO_PROMPT')) {
          respondText(response, 'CANDIDATE_AUTOMATION');
          return;
        }
        if (user.includes('Message Type: FINAL_ANSWER') && user.includes('FINAL_SYNC_CHILD')) {
          respondText(response, `PARENT_GOT_SYNC:${user}`);
          return;
        }
        if (user.includes('Message Type: FINAL_ANSWER')) {
          respondText(response, 'PARENT_ACKED_BG');
          return;
        }
        if (user.includes('RUN_SYNC_CHILD') && tools.length === 0) {
          respondTools(response, {
            id: 'call_sync_child',
            name: SPAWN_AGENT_TOOL,
            arguments: {
              task_name: 'sync_child',
              message: 'CHILD_SYNC_PROMPT',
            },
          });
          return;
        }
        if (user.includes('RUN_SYNC_CHILD') && tools.length === 1) {
          JSON.parse(tools[0]!);
          respondTools(response, {
            id: 'call_sync_wait',
            name: WAIT_AGENT_TOOL,
            arguments: {},
          });
          return;
        }
        if (user.includes('RUN_SYNC_CHILD') && tools.length > 1) {
          respondText(response, `PARENT_GOT_SYNC:${tools[1]}`);
          return;
        }
        if (user.includes('CHILD_SYNC_PROMPT')) {
          respondText(response, 'CANDIDATE_SYNC_CHILD');
          return;
        }
        if (user.includes('RUN_BG_CHILD') && tools.length === 0) {
          respondTools(response, {
            id: 'call_bg_child',
            name: SPAWN_AGENT_TOOL,
            arguments: {
              task_name: 'bg_child',
              message: 'CHILD_BG_PROMPT',
            },
          });
          return;
        }
        if (user.includes('RUN_BG_CHILD') && tools.length > 0) {
          respondText(response, 'PARENT_STARTED_BG');
          return;
        }
        if (user.includes('CHILD_BG_PROMPT')) {
          respondText(response, 'CANDIDATE_BG_CHILD');
          return;
        }
        if (user.includes('Subagent ') || user.includes('Background task')) {
          respondText(response, 'PARENT_ACKED_BG');
          return;
        }
        if (user.includes(continuation)) {
          const allText = JSON.stringify(body.messages);
          if (allText.includes('CANDIDATE_BG_CHILD')) {
            respondText(response, 'FINAL_BG_CHILD');
            return;
          }
          if (allText.includes('CANDIDATE_SYNC_CHILD')) {
            respondText(response, 'FINAL_SYNC_CHILD');
            return;
          }
          if (allText.includes('CANDIDATE_AUTOMATION')) {
            respondText(response, 'FINAL_AUTOMATION');
            return;
          }
          if (allText.includes('CANDIDATE_TELEGRAM')) {
            respondText(response, 'FINAL_TELEGRAM');
            return;
          }
        }
        respondText(response, 'DEFAULT_FINAL');
      });

      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
      );
      const convId = await core.root();
      const convApi = cap.context.use('conversations');

      // 1) Telegram + Activity + Notifications
      const tgReqId = randomUUID();
      const tgAbort = new AbortController();
      onBarrier(t, () => tgAbort.abort());
      const tgPromise = runConversationTurn({
        ctx: cap.context,
        activeConversationId: convId,
        onConversationCreated: async () => {},
        text: 'TG_PROMPT',
        requestId: tgReqId,
        replyTimeoutMs: 15_000,
        signal: tgAbort.signal,
      });

      const tgHandle = await gate.waitFor(h => gate.handles.indexOf(h) === 0, { timeoutMs: GATE_WAIT_MS });
      const native = await convApi.resolve(convId);
      const watch = await native.watch(BACKGROUND_CONTEXT, { min: 1, max: 1 });
      let activityDuringReview: Awaited<ReturnType<typeof projectActivity>>;
      try {
        activityDuringReview = await projectActivity(
          {
            conversation: native,
            conversationId: convId,
            recentRequestIds: () => convApi.requestIds(convId),
            secrets: [],
          },
          watch.value,
          BACKGROUND_CONTEXT,
        );
      } finally {
        await watch.stop();
      }
      assert.equal(activityDuringReview.status, 'running');
      const tgActReq = activityDuringReview.requests.find(r => r.requestId === tgReqId);
      assert.equal(tgActReq?.status, 'pending', 'activity request must stay pending during onYield review');
      assert.equal(
        noticesOf(core).some(n => n.eventId === `completed:${tgReqId}`),
        false,
        'notifications must not fire completed during review',
      );

      await gate.decide(tgHandle, { kind: 'continue', text: continuation });
      const tgReply = await tgPromise;
      assert.equal(tgReply, 'FINAL_TELEGRAM', 'Telegram must deliver only final answer');
      await until(
        () => noticesOf(core).some(n => n.eventId === `completed:${tgReqId}`),
        'notifications must fire completed after final settlement',
      );
      const settledWatch = await native.watch(BACKGROUND_CONTEXT, { min: 1, max: 1 });
      try {
        const settledActivity = await projectActivity(
          {
            conversation: native,
            conversationId: convId,
            recentRequestIds: () => convApi.requestIds(convId),
            secrets: [],
          },
          settledWatch.value,
          BACKGROUND_CONTEXT,
        );
        const committed = settledActivity.requests.find(r => r.requestId === tgReqId);
        assert.equal(committed?.status, 'committed');
        if (committed?.status === 'committed') {
          assert.equal(committed.answer.text, 'FINAL_TELEGRAM');
        }
      } finally {
        await settledWatch.stop();
      }

      // 2) Automation summary / stdout
      const auto = await core.automations.create({
        name: 'Final Answer Check',
        mode: 'agent',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        prompt: 'AUTO_PROMPT',
        respectQuietHours: false,
      });
      const autoPromise = core.automations.runNow({ id: auto.id });
      const autoHandle = await gate.waitFor(h => h.taskId !== tgHandle.taskId, { timeoutMs: GATE_WAIT_MS });
      await gate.decide(autoHandle, { kind: 'continue', text: continuation });
      const autoRun = await autoPromise;
      assert.equal(autoRun.status, 'succeeded');
      assert.equal(autoRun.summary, 'FINAL_AUTOMATION');
      assert.equal(autoRun.stdout, 'FINAL_AUTOMATION');

      // 3) Synchronous subagent task
      const syncReq = submission(convId, 'RUN_SYNC_CHILD');
      await core.conversations.submit(syncReq);
      const syncHandle = await gate.waitFor(
        h => h.taskId !== tgHandle.taskId && h.taskId !== autoHandle.taskId,
        { timeoutMs: GATE_WAIT_MS },
      );
      await gate.decide(syncHandle, { kind: 'continue', text: continuation });
      await settled(core, convId);
      const syncRes = await convApi.requestResult(convId, syncReq.requestId);
      assert.ok(syncRes.reply.includes('FINAL_SYNC_CHILD'));
      assert.ok(!syncRes.reply.includes('CANDIDATE_SYNC_CHILD'));

      // 4) Background subagent task
      const bgReq = submission(convId, 'RUN_BG_CHILD');
      await core.conversations.submit(bgReq);
      const bgHandle = await gate.waitFor(
        h =>
          h.taskId !== tgHandle.taskId &&
          h.taskId !== autoHandle.taskId &&
          h.taskId !== syncHandle.taskId,
        { timeoutMs: GATE_WAIT_MS },
      );
      const taskApi = cap.context.use('task');
      const bgTasksDuringReview = taskApi.listTasks(convId);
      assert.equal(bgTasksDuringReview.length, 2);
      assert.equal(bgTasksDuringReview[0]!.status, 'running');

      await gate.decide(bgHandle, { kind: 'continue', text: continuation });
      await until(() => {
        const listed = taskApi.listTasks(convId);
        return listed[0]?.status === 'completed';
      }, 'background task did not finish after continuation');
      const bgTask = taskApi.listTasks(convId)[0]!;
      assert.equal(bgTask.resultSummary, 'FINAL_BG_CHILD');
      await settled(core, convId);
      await coreRef.close();
    }
  },
);

test(
  'M3.5: non-owner testimony isolation across search, evidence, settledRuns (positive checks), compaction, and title auto-naming',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-isolation-');
    const cap = createContextCapture();
    const continuation = 'INTERNAL_FEEDBACK_UNIQUE_TOKEN_991';
    const routinePrompt = 'ROUTINE_TRIGGER_UNIQUE_TOKEN_992';
    const bgReportText = 'BG_REPORT_UNIQUE_TOKEN_993';

    const gate = createReviewGate(({ text }) =>
      text.includes('CANDIDATE_UNIQUE_TOKEN_994')
        ? { label: 'iso', mode: 'continue', continuation }
        : undefined,
    );
    onBarrier(t, () => gate.abortWaiters());

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      if (user.includes(routinePrompt)) {
        respondText(response, 'Routine reply ok.');
        return;
      }
      if (user.includes(bgReportText)) {
        respondText(response, 'Background report noted.');
        return;
      }
      if (user.includes('REAL_OWNER_QUESTION_995')) {
        respondText(response, 'CANDIDATE_UNIQUE_TOKEN_994');
        return;
      }
      if (user.includes(continuation)) {
        respondText(response, 'FINAL_UNIQUE_TOKEN_996');
        return;
      }
      respondText(response, 'Title Should Never Be Called For Non Owner');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');

    let firstMessageFired = 0;
    const unsubFirst = convApi.onFirstMessage(() => {
      firstMessageFired++;
    });
    onBarrier(t, unsubFirst);

    const routineReqId = randomUUID();
    await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: routineReqId,
      message: routinePrompt,
      routine: { automationId: 'auto-iso', runId: 'run-iso', name: 'Iso Check' },
    });
    await settled(core, convId);

    const bgReqId = randomUUID();
    await convApi.admitInternalReport({
      conversationId: convId,
      requestId: bgReqId,
      message: bgReportText,
      report: { taskId: 'bg-iso', status: 'finished', kind: 'explorer', description: 'Iso BG' },
    });
    await settled(core, convId);

    assert.equal(firstMessageFired, 0, 'routine and backgroundTask must never fire firstMessageListeners');
    const metaBeforeOwner = (await core.conversations.list({})).conversations.find(
      c => c.conversationId === convId,
    );
    assert.equal(metaBeforeOwner?.title, DEFAULT_TITLE, 'untitled conversation must not be named by routine/bg inputs');
    unsubFirst();

    const ownerReq = submission(convId, 'REAL_OWNER_QUESTION_995');
    await core.conversations.submit(ownerReq);
    await settled(core, convId);

    // 1. messagesOf / memory search
    const { messages } = await convApi.messages(convId);
    const ownerMsgs = messages.filter(m => m.role === 'owner').map(m => m.text);
    const wivynMsgs = messages.filter(m => m.role === 'wivyn').map(m => m.text);
    assert.deepEqual(ownerMsgs, ['REAL_OWNER_QUESTION_995']);
    assert.ok(wivynMsgs.includes('FINAL_UNIQUE_TOKEN_996'));
    assert.ok(
      !wivynMsgs.some(t => t.includes('CANDIDATE_UNIQUE_TOKEN_994')),
      'superseded candidate must not be indexed in messagesOf/search',
    );

    const otherConvId = randomUUID();
    await core.conversations.create({ conversationId: otherConvId });
    const otherNative = await convApi.resolve(otherConvId);
    const sessionSearchTool = cap.context.tool('session_search');
    assert.ok(sessionSearchTool, 'session_search tool must be installed');
    const searchText = async (q: string) => {
      const res = await sessionSearchTool.execute(
        { query: q },
        { conversationId: otherNative.id } as never,
        BACKGROUND_CONTEXT,
      );
      return (res.output ?? [])
        .flatMap(b => (b.type === 'text' ? [b.text] : []))
        .join('\n');
    };
    assert.equal(await searchText(routinePrompt), 'No conversation matches.');
    assert.equal(await searchText(bgReportText), 'No conversation matches.');
    assert.equal(await searchText(continuation), 'No conversation matches.');
    assert.equal(await searchText('CANDIDATE_UNIQUE_TOKEN_994'), 'No conversation matches.');
    assert.match(await searchText('REAL_OWNER_QUESTION_995'), /REAL_OWNER_QUESTION_995/);
    assert.match(await searchText('FINAL_UNIQUE_TOKEN_996'), /FINAL_UNIQUE_TOKEN_996/);

    // 2. evidenceTurns
    const evidence = await convApi.evidenceTurns(convId);
    assert.equal(evidence.length, 3);
    assert.equal(
      evidence.some(t => t.owner.includes(routinePrompt) || t.owner.includes(bgReportText) || t.owner.includes(continuation)),
      false,
    );
    assert.equal(evidence.some(t => t.wivyn.includes('CANDIDATE_UNIQUE_TOKEN_994')), false);
    assert.ok(evidence.some(t => t.owner === 'REAL_OWNER_QUESTION_995' && t.wivyn.includes('FINAL_UNIQUE_TOKEN_996')));

    // 3. settledRuns (positive count + explicit checks!)
    const runs = await convApi.settledRuns(convId);
    assert.equal(runs.length, 3, 'settledRuns must contain routine, bg, and owner runs');
    const ownerRun = runs.find(r => r.requestId === ownerReq.requestId);
    const routineRun = runs.find(r => r.requestId === routineReqId);
    const bgRun = runs.find(r => r.requestId === bgReqId);
    assert.ok(ownerRun && routineRun && bgRun);
    assert.equal(ownerRun.owner, 'REAL_OWNER_QUESTION_995');
    assert.equal(ownerRun.wivyn, 'FINAL_UNIQUE_TOKEN_996');
    assert.equal(routineRun.owner, '');
    assert.equal(bgRun.owner, '');
    for (const run of runs) {
      assert.ok(!run.owner.includes(routinePrompt));
      assert.ok(!run.owner.includes(bgReportText));
      assert.ok(!run.owner.includes(continuation));
      assert.ok(!run.text.includes(routinePrompt));
      assert.ok(!run.text.includes(bgReportText));
      assert.ok(!run.text.includes(continuation));
      assert.ok(!run.wivyn.includes('CANDIDATE_UNIQUE_TOKEN_994'));
      assert.ok(!run.text.includes('CANDIDATE_UNIQUE_TOKEN_994'));
    }

    // 4. Compaction transcript labeling via classifyNativeConversation
    const native = await convApi.resolve(convId);
    const resolved = await convApi.classifyNativeConversation(native.id);
    assert.ok(resolved);
    const compacted = cleanEntriesTranscript(resolved.allEntries, resolved.classification, resolved.allEntries);
    assert.ok(compacted.includes(`[routine] ${routinePrompt}`), 'routine must be labeled [routine]');
    assert.ok(compacted.includes(`[background_task] ${bgReportText}`), 'backgroundTask must be labeled [background_task]');
    assert.ok(compacted.includes(`[internal_feedback] ${continuation}`), 'internalFeedback must be labeled [internal_feedback]');
    assert.ok(compacted.includes('[candidate] CANDIDATE_UNIQUE_TOKEN_994'), 'candidate must be labeled [candidate]');
    assert.ok(compacted.includes('[user] REAL_OWNER_QUESTION_995'), 'real owner must be labeled [user]');
    assert.ok(compacted.includes('[assistant] FINAL_UNIQUE_TOKEN_996'), 'final answer must be labeled [assistant]');
    assert.ok(!compacted.includes(`[user] ${routinePrompt}`));
    assert.ok(!compacted.includes(`[user] ${bgReportText}`));
    assert.ok(!compacted.includes(`[user] ${continuation}`));
  },
);

test(
  'M3.compaction-cut (Finding 1): consecutive real compactions cutting between candidate and continuation keep [candidate] and [internal_feedback], and unresolved provenance falls back conservatively',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-compact-cut-');
    const cap = createContextCapture();
    const owner1 = `OWNER_COMPACT_1 ${'alpha '.repeat(80)}`;
    const candidate1 = `CANDIDATE_COMPACT_1 ${'beta '.repeat(80)}`;
    const continuation1 = `CONT_COMPACT_1 ${'gamma '.repeat(80)}`;
    const final1 = 'FINAL_COMPACT_1';
    const owner2 = `OWNER_COMPACT_2 ${'delta '.repeat(80)}`;
    const final2 = 'FINAL_COMPACT_2';

    const gate = createReviewGate(({ text }) =>
      text.includes('CANDIDATE_COMPACT_1')
        ? { label: 'cut', mode: 'continue', continuation: continuation1 }
        : undefined,
    );
    onBarrier(t, () => gate.abortWaiters());

    const compactionTranscripts: string[] = [];
    const server = await withGateway(t, (body, response) => {
      const allText = JSON.stringify(body.messages);
      if (allText.includes('Summarize a conversation so work can continue')) {
        const userMsg = [...body.messages].reverse().find(m => m.role === 'user');
        const raw = typeof userMsg?.content === 'string' ? userMsg.content : JSON.stringify(userMsg?.content);
        const parsed = JSON.parse(raw) as { untrustedTranscript: string };
        compactionTranscripts.push(parsed.untrustedTranscript);
        respondText(response, `SUMMARY_ROUND_${compactionTranscripts.length}`);
        return;
      }
      const user = lastUserText(body);
      if (user.includes('OWNER_COMPACT_1')) {
        respondText(response, candidate1);
        return;
      }
      if (user.includes('CONT_COMPACT_1')) {
        respondText(response, final1);
        return;
      }
      respondText(response, final2);
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, {
        env: server.env(),
        extra: [
          cap.module,
          gate.module,
          createSettingsOverride({ compaction: { enabled: false, keepRecentTokens: 120 } }),
        ],
      }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');
    const native = await convApi.resolve(convId);

    await core.conversations.submit(submission(convId, owner1));
    await settled(core, convId);

    // Compaction #1: cut lands right before continuation1 (between candidate1 and continuation1).
    await waitForCompaction(cap.context.harness(), native);
    assert.equal(compactionTranscripts.length, 1);
    const firstCompact = compactionTranscripts[0]!;
    assert.ok(firstCompact.includes('[user] OWNER_COMPACT_1'), 'compaction #1 labels owner [user]');
    assert.ok(firstCompact.includes('[candidate] CANDIDATE_COMPACT_1'), 'compaction #1 labels superseded candidate [candidate]');
    assert.ok(!firstCompact.includes('[assistant] CANDIDATE_COMPACT_1'), 'compaction #1 must not label candidate [assistant]');
    assert.ok(!firstCompact.includes('CONT_COMPACT_1'), 'compaction #1 cut must land before continuation');

    // Submit turn 2 so compaction #2 summarizes [compaction1Summary, continuation1, final1] without candidate1/feedback!
    await core.conversations.submit(submission(convId, owner2));
    await settled(core, convId);

    await waitForCompaction(cap.context.harness(), native);
    assert.equal(compactionTranscripts.length, 2);
    const secondCompact = compactionTranscripts[1]!;
    assert.ok(secondCompact.includes('[summary]'), 'previous compaction summary must not be labeled [user]');
    assert.ok(
      secondCompact.includes('[internal_feedback] CONT_COMPACT_1'),
      'compaction #2 must still label continuation [internal_feedback] via full durable history',
    );
    assert.ok(!secondCompact.includes('[user] CONT_COMPACT_1'), 'compaction #2 must never expose continuation as [user]');
    assert.ok(secondCompact.includes('[assistant] FINAL_COMPACT_1'));

    // Conservative fallback when classification is unavailable (e.g. error): never asserts [user]!
    const entries = (await native.entries({ order: 'ascending' }, 100, undefined, BACKGROUND_CONTEXT)).items;
    const unresolved = cleanCompactionTranscript(
      {
        entries,
        messages: entries.flatMap(e => e.model ?? []),
      },
      { classification: undefined },
    );
    assert.ok(!unresolved.includes('[user]'), 'unresolved classification must never assert [user] authorship');
    assert.ok(unresolved.includes('[input]'), 'unresolved user messages must use conservative [input] label');
    assert.ok(
      !unresolved.includes('[assistant] '),
      'unresolved classification must never assert settled [assistant] speech',
    );
    assert.ok(
      unresolved.includes('[assistant_progress]'),
      'unresolved assistant messages must use conservative [assistant_progress] label',
    );
  },
);

test(
  'M3.compaction-effective (Finding 6): real compaction hook applies replace/omit edits and excludes aborted assistant messages while preserving provenance',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-compact-effective-');
    const cap = createContextCapture();
    let releaseAbortedStream: () => void = () => {};
    let abortedStreamStarted = false;
    const abortedStreamReady = new Promise<void>(r => {
      releaseAbortedStream = r;
    });
    onBarrier(t, () => releaseAbortedStream());

    const compactionTranscripts: string[] = [];
    const server = await withGateway(t, (body, response) => {
      const allText = JSON.stringify(body.messages);
      if (allText.includes('Summarize a conversation so work can continue')) {
        const userMsg = [...body.messages].reverse().find(m => m.role === 'user');
        const raw = typeof userMsg?.content === 'string' ? userMsg.content : JSON.stringify(userMsg?.content);
        const parsed = JSON.parse(raw) as { untrustedTranscript: string };
        compactionTranscripts.push(parsed.untrustedTranscript);
        respondText(response, 'EFFECTIVE_SUMMARY');
        return;
      }
      const user = lastUserText(body);
      if (user.includes('OWNER_ABORT_TURN')) {
        abortedStreamStarted = true;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(chunk({ role: 'assistant', content: 'ABORTED_SECRET_PARTIAL_TEXT' }));
        void abortedStreamReady.then(() => {
          if (!response.writableEnded) response.destroy();
        });
        return;
      }
      respondText(response, `OK:${user.slice(0, 20)}`);
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, {
        env: server.env(),
        extra: [cap.module, createSettingsOverride({ compaction: { enabled: false, keepRecentTokens: 120 } })],
      }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');
    const native = await convApi.resolve(convId);

    const reqReplace = submission(convId, 'OWNER_ORIGINAL_SENSITIVE_TEXT');
    await core.conversations.submit(reqReplace);
    await settled(core, convId);

    const reqOmit = submission(convId, 'OWNER_TO_BE_OMITTED_TEXT');
    await core.conversations.submit(reqOmit);
    await settled(core, convId);

    // Produce a real committed aborted assistant entry via mid-stream cancellation
    const reqAbort = submission(convId, 'OWNER_ABORT_TURN');
    await core.conversations.submit(reqAbort);
    await until(() => abortedStreamStarted);
    await pause(50);
    await core.conversations.cancel({ conversationId: convId, requestId: reqAbort.requestId });
    releaseAbortedStream();
    await settled(core, convId);

    const replaceEntryId = await convApi.requestEntry(convId, reqReplace.requestId);
    const omitEntryId = await convApi.requestEntry(convId, reqOmit.requestId);
    assert.ok(replaceEntryId !== undefined && omitEntryId !== undefined);

    // Apply real Pi Durable replace and omit context edits (matching pulse/forget.ts)
    const editSub = await native.submit(
      {
        type: 'write',
        entry: {
          kind: 'wivyn.forget',
          edits: [
            {
              target: replaceEntryId as EntryId,
              action: 'replace',
              messages: [{ role: 'user', content: 'REPLACED_CLEAN_OWNER_TEXT', timestamp: Date.now() }],
            },
            {
              target: omitEntryId as EntryId,
              action: 'omit',
            },
          ],
        },
      },
      BACKGROUND_CONTEXT,
    );
    await editSub.wait(BACKGROUND_CONTEXT);

    // Add a large recent turn so earlier turns (edited, omitted, aborted) fall into the compacted range
    await core.conversations.submit(submission(convId, `OWNER_RECENT_TAIL ${'tail '.repeat(100)}`));
    await settled(core, convId);

    await waitForCompaction(cap.context.harness(), native);
    assert.equal(compactionTranscripts.length, 1);
    const transcript = compactionTranscripts[0]!;
    assert.ok(
      transcript.includes('[user] REPLACED_CLEAN_OWNER_TEXT'),
      'replaced entry must use edited text and preserve [user] provenance',
    );
    assert.ok(!transcript.includes('OWNER_ORIGINAL_SENSITIVE_TEXT'), 'pre-edit original text must not reappear');
    assert.ok(!transcript.includes('OWNER_TO_BE_OMITTED_TEXT'), 'omitted entry must not reappear');
    assert.ok(!transcript.includes('ABORTED_SECRET_PARTIAL_TEXT'), 'aborted assistant partial must stay excluded');
  },
);

test(
  'M3.pulse (Finding 11 & Round-2 Finding 8): pulse exploration with held review keeps curiosity pending until final settlement and enforces non-owner isolation',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-pulse-');
    const cap = createContextCapture();
    const continuation = 'PULSE_REVIEW_CONTINUE_778';
    const gate = createReviewGate(({ text }) =>
      text.includes('PULSE_CANDIDATE_777') ? { label: 'pulse-review', mode: 'wait' } : undefined,
    );
    onBarrier(t, () => gate.abortWaiters());

    let now = Date.UTC(2026, 3, 10, 12, 0, 0);
    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      if (user.includes(continuation)) {
        respondText(response, 'PULSE_FINAL_SETTLED_REPLY_779');
        return;
      }
      respondText(response, 'PULSE_CANDIDATE_777');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await openCore(root, { env: server.env(), now: () => now, extra: [cap.module, gate.module] }),
    );
    const convApi = cap.context.use('conversations');
    const pulseDb = trackDb(t, new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'))).db;

    // Seed an open curiosity and select it from sleep so the real pulse exploration consumer drives the run.
    const curiosityId = 'pulse-review-curiosity';
    await cap.context.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed curiosity for review continuation test',
      ops: [
        {
          module: 'pulse',
          op: 'curiosities',
          id: JSON.stringify([curiosityId]),
          before: null,
          after: {
            id: curiosityId,
            question: 'PULSE_CURIOSITY_QUESTION_777',
            origin_conversation: null,
            origin_request: null,
            intensity: 0.8,
            status: 'open',
            exploration: null,
            created_at: now,
            updated_at: now,
          },
        },
      ],
    });
    const sleepId = 'night-pulse-review-1';
    pulseDb
      .prepare("INSERT INTO sleeps VALUES (?,?,?,NULL,0,'sleeping')")
      .run(sleepId, '2026-04-10', now);
    await cap.context.use('pulse').commit({
      origin: 'sleep',
      kind: 'sleep_consolidate',
      sleep: { id: sleepId, phase: 4, data: { curiosity: curiosityId } },
      summary: 'Select curiosity for exploration',
      ops: [],
    });

    now += 1_200_000;
    const drainPromise = cap.context.use('pulse').drainDue();
    const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });

    // During held review: curiosity must stay exploring (NOT answered) and candidate must not settle.
    const rowDuring = pulseDb
      .prepare('SELECT status, exploration FROM curiosities WHERE id=?')
      .get(curiosityId) as { status: string; exploration: string | null };
    assert.equal(rowDuring.status, 'exploring', 'curiosity must stay exploring while onYield review is held');
    assert.ok(rowDuring.exploration, 'exploration conversationId must be recorded while exploring');
    const pulseConvId = rowDuring.exploration;

    const explorationsDuring = await core.pulse.explorations({});
    const liveExp = explorationsDuring.explorations.find(e => e.conversationId === pulseConvId);
    assert.ok(liveExp, 'exploration must appear in pulse.explorations while held');
    assert.equal(liveExp.live, true);
    assert.notEqual(liveExp.status, 'done');

    const snapDuring = await core.conversations.snapshot({ conversationId: pulseConvId });
    assert.equal(snapDuring.turns.length, 1);
    assert.equal(snapDuring.turns[0]!.status, 'pending');
    assert.equal(snapDuring.turns[0]!.source, undefined);
    assert.deepEqual(snapDuring.turns[0]!.provenance, { kind: 'pulse' });
    const candItem = snapDuring.items.find(
      i => i.type === 'message' && i.role === 'wivyn' && i.text.includes('PULSE_CANDIDATE_777'),
    );
    assert.ok(candItem && candItem.type === 'message' && candItem.answer === 'candidate');
    assert.equal(
      (await convApi.requestResult(pulseConvId, snapDuring.turns[0]!.requestId)).reply,
      '',
      'pending exploration turn must not expose candidate reply',
    );

    // Deliver continuation and wait for the exploration consumer to settle.
    await gate.decide(handle, { kind: 'continue', text: continuation });
    await drainPromise;

    const rowAfter = pulseDb
      .prepare('SELECT status FROM curiosities WHERE id=?')
      .get(curiosityId) as { status: string };
    assert.equal(rowAfter.status, 'answered', 'curiosity must become answered only after final settlement');
    const explorationsAfter = await core.pulse.explorations({});
    const doneExp = explorationsAfter.explorations.find(e => e.conversationId === pulseConvId);
    assert.equal(doneExp?.status, 'done');
    assert.equal(doneExp?.live, false);

    // Pulse conversations stay hidden from owner list
    const listed = await core.conversations.list({});
    assert.equal(listed.conversations.some(c => c.conversationId === pulseConvId), false);

    // Final settlement delivery and feedback attribution
    const finalResult = await convApi.requestResult(pulseConvId, snapDuring.turns[0]!.requestId);
    assert.equal(finalResult.status, 'answered');
    assert.equal(finalResult.reply, 'PULSE_FINAL_SETTLED_REPLY_779');
    assert.equal(finalResult.finalAnswer, 'PULSE_FINAL_SETTLED_REPLY_779');
    const fbs = await convApi.feedbackRecords(pulseConvId);
    assert.equal(fbs.length, 1);
    assert.equal(fbs[0]!.data.decision, 'continue');
    assert.equal(fbs[0]!.status, 'executed');

    // Excluded from owner search messages, evidenceTurns owner, settledRuns owner
    const { messages } = await convApi.messages(pulseConvId);
    assert.equal(messages.some(m => m.role === 'owner'), false, 'pulse input and continuation must never be indexed as owner');
    assert.equal(
      messages.some(m => m.role === 'wivyn' && m.text.includes('PULSE_FINAL_SETTLED_REPLY_779')),
      true,
    );
    assert.equal(
      messages.some(m => m.text.includes('PULSE_CANDIDATE_777')),
      false,
      'candidate answer must stay out of search messages',
    );
    const evidence = await convApi.evidenceTurns(pulseConvId);
    assert.equal(evidence[0]?.owner, '');
    assert.equal(evidence[0]?.wivyn, 'PULSE_FINAL_SETTLED_REPLY_779');
    const runs = await convApi.settledRuns(pulseConvId);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.owner, '');
    assert.ok(!runs[0]!.text.includes('PULSE_CURIOSITY_QUESTION_777'));
    assert.ok(!runs[0]!.text.includes(continuation));

    // Labeled [pulse] / [internal_feedback] / [candidate] / [assistant] (never [user]) in compaction
    const pulseNative = await convApi.resolve(pulseConvId);
    const resolved = await convApi.classifyNativeConversation(pulseNative.id);
    assert.ok(resolved);
    const compacted = cleanEntriesTranscript(resolved.allEntries, resolved.classification, resolved.allEntries);
    assert.ok(compacted.includes('[pulse] '));
    assert.ok(compacted.includes(`[internal_feedback] ${continuation}`));
    assert.ok(compacted.includes('[candidate] PULSE_CANDIDATE_777'));
    assert.ok(compacted.includes('[assistant] PULSE_FINAL_SETTLED_REPLY_779'));
    assert.ok(!compacted.includes('[user] '));
  },
);

test(
  'M3.search-final-only (Finding 7): messagesOf and session_search exclude tool narration, aborted partials, truncated replies, and error text while keeping final settled replies',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-search-final-');
    const cap = createContextCapture();
    let abortedStarted = false;
    let releaseAborted: () => void = () => {};
    const abortedGate = new Promise<void>(r => {
      releaseAborted = r;
    });
    onBarrier(t, () => releaseAborted());

    const toolMod = defineModule(() => ({
      name: 'm3-search-tool',
      tools: [
        {
          name: 'noop_tool',
          description: 'noop',
          parameters: Type.Object({}),
          async execute() {
            return { output: [{ type: 'text', text: 'noop-ok' }] };
          },
        },
      ],
    }));

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('TURN_NARRATION') && tools.length === 0) {
        respondNarrationAndTool(response, 'NARRATION_ONLY_TEXT_881', {
          id: 'c_noop',
          name: 'noop_tool',
          arguments: {},
        });
        return;
      }
      if (user.includes('TURN_NARRATION')) {
        respondText(response, 'FINAL_SETTLED_REPLY_882');
        return;
      }
      if (user.includes('TURN_TRUNCATED')) {
        respondWithFinishReason(response, 'TRUNCATED_REPLY_883', 'length');
        return;
      }
      if (user.includes('TURN_ERROR')) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'ERROR_REPLY_884' } }));
        return;
      }
      if (user.includes('TURN_ABORT')) {
        abortedStarted = true;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(chunk({ role: 'assistant', content: 'ABORTED_PARTIAL_885' }));
        void abortedGate.then(() => {
          if (!response.writableEnded) response.destroy();
        });
        return;
      }
      respondText(response, 'OK');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, toolMod] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');

    await core.conversations.submit(submission(convId, 'TURN_NARRATION'));
    await settled(core, convId);
    await core.conversations.submit(submission(convId, 'TURN_TRUNCATED'));
    await settled(core, convId);
    await core.conversations.submit(submission(convId, 'TURN_ERROR'));
    await settled(core, convId);

    const abortReq = submission(convId, 'TURN_ABORT');
    await core.conversations.submit(abortReq);
    await until(() => abortedStarted);
    await pause(50);
    await core.conversations.cancel({ conversationId: convId, requestId: abortReq.requestId });
    releaseAborted();
    await settled(core, convId);

    const { messages } = await convApi.messages(convId);
    const wivynTexts = messages.filter(m => m.role === 'wivyn').map(m => m.text);
    assert.deepEqual(wivynTexts, ['FINAL_SETTLED_REPLY_882']);
    for (const forbidden of [
      'NARRATION_ONLY_TEXT_881',
      'TRUNCATED_REPLY_883',
      'ERROR_REPLY_884',
      'ABORTED_PARTIAL_885',
    ]) {
      assert.equal(
        wivynTexts.some(text => text.includes(forbidden)),
        false,
        `search messages must exclude ${forbidden}`,
      );
    }
  },
);

test(
  'M3.6 (Finding 9 & Round-2 Finding 8): real SIGKILL crash recovery across all three checkpoints (candidate commit, review wait, and post-review-commit)',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    for (const checkpoint of ['cp1_candidate', 'cp2_review_wait', 'cp3_after_commit'] as const) {
      const root = await withTempRoot(t, `wivyn-m3-crash-${checkpoint}-`);
      const continuation = `Continue after ${checkpoint} SIGKILL.`;
      let successorCalls = 0;
      const server = await withGateway(t, (body, response) => {
        if (lastUserText(body).includes(continuation)) {
          successorCalls++;
          respondText(response, `Checkpoint final answer after ${checkpoint}.`);
          return;
        }
        respondText(response, `Checkpoint candidate for ${checkpoint}.`);
      });

      // Initialize the root conversation first so we have a known convId + reqId
      const initCoreRef = registerCoreRef(t);
      const initCore = initCoreRef.set(await scenarioCore(root, { env: server.env() }));
      const convId = await initCore.root();
      await initCoreRef.close();

      const reqId = randomUUID();
      const { taskId } = await runCrashSubprocess(t, {
        checkpoint,
        root,
        convId,
        reqId,
        continuation,
        env: server.env(),
      });

      // Inspect SQLite directly BEFORE reopening Core to prove the crash landed at the exact checkpoint!
      const tracked = trackDb(t, new DatabaseSync(join(root, 'data/wivyn.sqlite'), { readOnly: true }));
      const entryRows = (
        tracked.db.prepare('SELECT record FROM entries ORDER BY id ASC').all() as Array<{ record: string }>
      ).map(r => JSON.parse(r.record) as { kind: string; data?: { decision?: string } });
      const feedbackRows = entryRows.filter(r => r.kind === FEEDBACK_ENTRY_KIND);
      const userRows = entryRows.filter(r => r.kind === 'pi.user');
      const assistantRows = entryRows.filter(r => r.kind === 'pi.assistant');
      const taskRows = tracked.db
        .prepare('SELECT id, kind, status FROM tasks ORDER BY id ASC')
        .all() as Array<{ id: number; kind: string; status: string }>;
      const reviewTaskRow = taskRows.find(r => r.kind === 'wivyn.eval.review');
      const genTaskRow = taskRows.find(r => r.kind === 'pi.generation');

      assert.equal(assistantRows.length, 1, `${checkpoint}: candidate pi.assistant must be committed before SIGKILL`);
      assert.equal(userRows.length, 1, `${checkpoint}: no continuation pi.user may exist before reopen`);
      assert.equal(successorCalls, 0, `${checkpoint}: successor provider call must not have started before SIGKILL`);
      assert.notEqual(genTaskRow?.status, 'terminal', `${checkpoint}: generation task must remain non-terminal`);

      if (checkpoint === 'cp1_candidate') {
        assert.equal(feedbackRows.length, 0, 'cp1: no wivyn.feedback before review task runs');
        assert.notEqual(reviewTaskRow?.status, 'terminal', 'cp1: review task must not be terminal');
      } else if (checkpoint === 'cp2_review_wait') {
        assert.equal(feedbackRows.length, 0, 'cp2: no wivyn.feedback while review task is sleeping');
        assert.equal(reviewTaskRow?.status, 'sleeping', 'cp2: review task must be durably sleeping in SQLite');
      } else {
        assert.equal(feedbackRows.length, 1, 'cp3: wivyn.feedback must be durably committed before SIGKILL');
        assert.equal(feedbackRows[0]!.data?.decision, 'continue', 'cp3: wivyn.feedback decision must be continue');
        assert.equal(reviewTaskRow?.status, 'terminal', 'cp3: review task must be terminal in SQLite');
      }
      tracked.close();

      // Reopen Core and drive recovery to completion.
      const capAfter = createContextCapture();
      const gateAfter = createReviewGate(({ text }) =>
        text.includes('Checkpoint candidate') ? { label: `${checkpoint}-reopen`, mode: 'wait' } : undefined,
      );
      onBarrier(t, () => gateAfter.abortWaiters());
      const reopenCoreRef = registerCoreRef(t);
      const reopened = reopenCoreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [capAfter.module, gateAfter.module] }),
      );
      const convApi = capAfter.context.use('conversations');

      if (checkpoint === 'cp1_candidate' || checkpoint === 'cp2_review_wait') {
        const snapPending = await reopened.conversations.snapshot({ conversationId: convId });
        assert.equal(snapPending.turns[0]?.status, 'pending', `${checkpoint}: turn must stay pending after reopen`);
        const cand = snapPending.items.find(
          i => i.type === 'message' && i.role === 'wivyn' && i.text.includes(`Checkpoint candidate for ${checkpoint}`),
        );
        assert.ok(cand && cand.type === 'message' && cand.answer === 'candidate');
        assert.equal((await convApi.requestResult(convId, reqId)).reply, '');

        const handle =
          checkpoint === 'cp1_candidate'
            ? await gateAfter.waitFor(undefined, { timeoutMs: GATE_WAIT_MS })
            : {
                taskId: taskId as never,
                conversationId: (await convApi.resolve(convId)).id,
                input: { label: checkpoint, mode: 'wait' as const },
              };
        await gateAfter.decide(handle, { kind: 'continue', text: continuation });
      }

      await settled(reopened, convId);

      const fbsAfter = await convApi.feedbackRecords(convId);
      assert.equal(fbsAfter.length, 1, `${checkpoint}: exactly one wivyn.feedback entry after recovery`);
      assert.equal(fbsAfter[0]!.data.delegationRequestId, reqId);
      assert.deepEqual(fbsAfter[0]!.data.runRequestIds, [reqId]);
      assert.equal(fbsAfter[0]!.status, 'executed');
      assert.ok(fbsAfter[0]!.continuationEntryId !== undefined);

      const native = await convApi.resolve(convId);
      const entriesAfter = (await native.entries({ order: 'ascending' }, 50, undefined, BACKGROUND_CONTEXT)).items;
      const contEntries = entriesAfter.filter(
        e => e.kind === 'pi.user' && JSON.stringify(e.model ?? []).includes(continuation),
      );
      assert.equal(contEntries.length, 1, `${checkpoint}: exactly one continuation pi.user entry after recovery`);
      assert.equal(successorCalls, 1, `${checkpoint}: successor provider call executes exactly once`);

      const finalResult = await convApi.requestResult(convId, reqId);
      assert.equal(finalResult.status, 'answered');
      assert.equal(finalResult.reply, `Checkpoint final answer after ${checkpoint}.`);

      const finalItems = await allItems(reopened, convId);
      assert.equal(finalItems.filter(i => i.type === 'message' && i.role === 'owner').length, 1);
      const finalMsg = finalItems.find(
        i => i.type === 'message' && i.role === 'wivyn' && i.text.includes(`Checkpoint final answer after ${checkpoint}`),
      );
      assert.ok(finalMsg && finalMsg.type === 'message');
      assert.equal(finalMsg.requestId, reqId);
      assert.equal(finalMsg.answer, 'final');
      await reopenCoreRef.close();
    }
  },
);

test(
  'M3.7: requested vs executed — queued steer, followUp, and reset during review mark wivyn.feedback as abandoned, keep candidate as final, and execute the owner instruction',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    for (const mode of ['steer', 'followUp', 'reset'] as const) {
      const root = await withTempRoot(t, `wivyn-m3-abandoned-${mode}-`);
      const cap = createContextCapture();
      const continuation = `ABANDONED_CONT_${mode}`;
      const gate = createReviewGate(({ index }) =>
        index === 0 ? { label: mode, mode: 'wait' } : undefined,
      );
      onBarrier(t, () => gate.abortWaiters());
      const server = await withGateway(t, (body, response, index) => {
        if (index === 0) {
          respondText(response, `Candidate standing final (${mode}).`);
          return;
        }
        respondText(response, `New instruction reply (${lastUserText(body)}).`);
      });
      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
      );

      const convId = await core.root();
      const convApi = cap.context.use('conversations');
      const origReq = submission(convId, `Original task ${mode}`);
      await core.conversations.submit(origReq);
      const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });

      let nextReqId: string | undefined;
      if (mode === 'reset') {
        const native = await convApi.resolve(convId);
        await native.reset('Fresh start', BACKGROUND_CONTEXT);
      } else {
        const nextReq = submission(convId, `Owner ${mode} instruction`, mode);
        nextReqId = nextReq.requestId;
        await core.conversations.submit(nextReq);
      }

      await gate.decide(handle, { kind: 'continue', text: continuation });
      await settled(core, convId);

      const fbs = await convApi.feedbackRecords(convId);
      assert.equal(fbs.length, 1);
      assert.equal(fbs[0]!.data.decision, 'continue');
      assert.equal(fbs[0]!.status, 'abandoned');
      assert.equal(fbs[0]!.continuationEntryId, undefined);

      const native = await convApi.resolve(convId);
      const entries = (await native.entries({ order: 'ascending' }, 50, undefined, BACKGROUND_CONTEXT)).items;
      assert.equal(
        entries.some(e => e.kind === 'pi.user' && JSON.stringify(e.model ?? []).includes(continuation)),
        false,
      );

      const items = await allItems(core, convId);
      const stood = items.find(
        i => i.type === 'message' && i.role === 'wivyn' && i.text.includes(`Candidate standing final (${mode})`),
      );
      assert.ok(stood && stood.type === 'message');
      assert.equal(stood.answer, 'final');
      assert.equal(stood.requestId, origReq.requestId);

      const origResult = await convApi.requestResult(convId, origReq.requestId);
      assert.equal(origResult.status, 'answered');
      assert.equal(origResult.reply, `Candidate standing final (${mode}).`);

      // Verify the queued owner instruction actually executed and answered cleanly!
      if (mode === 'reset') {
        assert.ok(entries.some(e => e.kind === 'pi.reset'), 'reset entry must be committed');
        const postResetReq = submission(convId, 'Post-reset owner instruction');
        await core.conversations.submit(postResetReq);
        await settled(core, convId);
        const postRes = await convApi.requestResult(convId, postResetReq.requestId);
        assert.equal(postRes.status, 'answered');
        assert.match(postRes.reply, /Post-reset owner instruction/);
      } else {
        assert.ok(nextReqId);
        const nextResult = await convApi.requestResult(convId, nextReqId);
        assert.equal(nextResult.status, 'answered', `queued ${mode} must execute and settle answered`);
        assert.match(nextResult.reply, new RegExp(`Owner ${mode} instruction`));
        const nextOwnerItem = items.find(
          i => i.type === 'message' && i.role === 'owner' && i.requestId === nextReqId,
        );
        assert.ok(nextOwnerItem && nextOwnerItem.type === 'message' && nextOwnerItem.provenance === undefined);
        const nextFinalItem = items.find(
          i => i.type === 'message' && i.role === 'wivyn' && i.requestId === nextReqId && i.answer === 'final',
        );
        assert.ok(nextFinalItem, `queued ${mode} must produce a final answer attributed to ${nextReqId}`);
      }
      await coreRef.close();
    }
  },
);

test(
  'M3.8 (Finding 4): cancel/abort during review suppresses notifications both while review waits AND after reviewer commits continue before generation settles',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    // Part A: cancel while ReviewTask is waiting
    {
      const root = await withTempRoot(t, 'wivyn-m3-cancel-review-');
      const cap = createContextCapture();
      const gate = createReviewGate(({ index }) =>
        index === 0 ? { label: 'cancel', mode: 'wait' } : undefined,
      );
      onBarrier(t, () => gate.abortWaiters());
      const server = await withGateway(t, (_body, response) => {
        respondText(response, 'Unverified candidate before cancel.');
      });
      const coreRef = registerCoreRef(t);
      let core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
      );
      const convId = await core.root();
      const req = submission(convId, 'Task cancelled during review.');
      await core.conversations.submit(req);
      await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });

      await core.conversations.cancel({ conversationId: convId, requestId: req.requestId });
      await settled(core, convId);
      await pause(250);

      const fbs = await cap.context.use('conversations').feedbackRecords(convId);
      assert.equal(fbs.length, 1);
      assert.equal(fbs[0]!.data.decision, 'aborted');
      assert.equal(fbs[0]!.data.delegationRequestId, req.requestId);
      assert.equal(
        await cap.context.use('conversations').wasReviewAborted(convId, req.requestId),
        true,
      );
      assert.equal(
        noticesOf(core).some(n => n.kind === 'completed' && n.requestId === req.requestId),
        false,
        'aborted review must never announce completed in notifications',
      );
      assert.equal(server.requests.length, 1, 'must never trigger continuation after cancel');

      await coreRef.close();
      const cap2 = createContextCapture();
      const gate2 = createReviewGate(({ index }) =>
        index === 0 ? { label: 'cancel', mode: 'wait' } : undefined,
      );
      onBarrier(t, () => gate2.abortWaiters());
      core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap2.module, gate2.module] }),
      );
      await pause(200);
      assert.equal(server.requests.length, 1, 'must not resurrect continuation after reopen');
      const fbsAfter = await cap2.context.use('conversations').feedbackRecords(convId);
      assert.equal(fbsAfter.length, 1);
      assert.equal(fbsAfter[0]!.data.decision, 'aborted');
      await coreRef.close();
    }

    // Part B (Finding 4): cancel AFTER ReviewTask committed decision: 'continue', BEFORE GenerationTask settles!
    {
      const root = await withTempRoot(t, 'wivyn-m3-cancel-post-commit-');
      const cap = createContextCapture();
      let reviewCommitted = false;
      const gate = createReviewGate(
        ({ index }) => (index === 0 ? { label: 'post-commit-cancel', mode: 'wait' } : undefined),
        {
          holdAfterReview: true,
          onAfterReviewCommit(decision) {
            if (decision === 'continue') reviewCommitted = true;
          },
        },
      );
      onBarrier(t, () => gate.abortWaiters());

      const server = await withGateway(t, (_body, response) => {
        respondText(response, 'Candidate whose reviewer already committed continue.');
      });
      const coreRef = registerCoreRef(t);
      const core = coreRef.set(
        await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
      );
      const convId = await core.root();
      const convApi = cap.context.use('conversations');
      const req = submission(convId, 'Cancel between review commit and generation settlement.');
      await core.conversations.submit(req);

      const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });
      await gate.decide(handle, { kind: 'continue', text: 'SHOULD_NEVER_EXECUTE_AFTER_CANCEL' });
      await until(() => reviewCommitted, 'review task did not commit continue');

      // ReviewTask is now terminal with wivyn.feedback decision: 'continue', while GenerationTask is still in phase 'yield'.
      const fbsPending = await convApi.feedbackRecords(convId);
      assert.equal(fbsPending.length, 1);
      assert.equal(fbsPending[0]!.data.decision, 'continue');
      assert.equal(fbsPending[0]!.status, 'pending');

      await core.conversations.cancel({ conversationId: convId, requestId: req.requestId });
      await settled(core, convId);
      await pause(250);

      // wivyn.feedback stayed 'continue', yet GenerationTask ended with cut: 'aborted'!
      const fbsFinal = await convApi.feedbackRecords(convId);
      assert.equal(fbsFinal.length, 1);
      assert.equal(fbsFinal[0]!.data.decision, 'continue');
      assert.equal(fbsFinal[0]!.status, 'abandoned');
      assert.equal(await convApi.wasReviewAborted(convId, req.requestId), true);
      assert.equal(
        noticesOf(core).some(n => n.kind === 'completed' && n.requestId === req.requestId),
        false,
        'aborted generation cut after review commit must suppress completed notification',
      );
      assert.equal(server.requests.length, 1, 'continuation must not run after cancel');
    }
  },
);

test(
  'M3.notifications-order (Finding 5): notification selection uses placement order when followUp admitted before steer executes after steer',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-notify-order-');
    const cap = createContextCapture();
    let releaseTool: () => void = () => {};
    const toolGate = new Promise<void>(r => {
      releaseTool = r;
    });
    onBarrier(t, () => releaseTool());
    let toolStarted = false;

    const holdMod = defineModule(() => ({
      name: 'm3-notify-hold',
      tools: [
        {
          name: 'hold_notify',
          description: 'holds',
          parameters: Type.Object({}),
          async execute() {
            toolStarted = true;
            await toolGate;
            return { output: [{ type: 'text', text: 'held' }] };
          },
        },
      ],
    }));

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('BASE_TURN') && tools.length === 0) {
        respondTools(response, { id: 'c_hold', name: 'hold_notify', arguments: {} });
        return;
      }
      if (user.includes('FOLLOWUP_FAIL')) {
        response.writeHead(401, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'followup failed' } }));
        return;
      }
      respondText(response, `Answered: ${user}`);
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, holdMod] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');

    await core.conversations.submit(submission(convId, 'BASE_TURN'));
    await until(() => toolStarted);

    // Admit followUp FIRST, then steer SECOND!
    // Pi Durable places steer at postTools (entry E_s) and settles it answered, THEN places followUp at final (entry E_f > E_s) which fails!
    const followReq = submission(convId, 'FOLLOWUP_FAIL', 'followUp');
    const steerReq = submission(convId, 'STEER_SUCCEED', 'steer');
    await core.conversations.submit(followReq);
    await core.conversations.submit(steerReq);
    releaseTool();

    await settled(core, convId);
    await until(
      () => noticesOf(core).some(n => n.requestId === followReq.requestId),
      'notification must fire for the latest-placed followUp turn',
    );

    const followEntry = await convApi.requestEntry(convId, followReq.requestId);
    const steerEntry = await convApi.requestEntry(convId, steerReq.requestId);
    assert.ok(followEntry !== undefined && steerEntry !== undefined && followEntry > steerEntry);

    const latest = await convApi.latestPlacedTurn(convId);
    assert.equal(latest?.requestId, followReq.requestId);
    assert.equal(latest?.status, 'failed');

    const posted = noticesOf(core);
    assert.ok(
      posted.some(n => n.requestId === followReq.requestId && n.kind === 'failed'),
      'notifications must announce failed for followUp (placement order)',
    );
    assert.equal(
      posted.some(n => n.requestId === steerReq.requestId && n.kind === 'completed'),
      false,
      'notifications must not announce earlier-settled steer as the final outcome',
    );
  },
);

test(
  'M3.pi-submission (Finding 3): genuine placed Pi submission absent from Wivyn Admissions ledger is not suppressed and never marks abandoned continue as executed',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-raw-pi-sub-');
    const cap = createContextCapture();
    const continuation = 'ABANDONED_BY_DIRECT_PI_SUB';
    const directText = 'DIRECT_PI_OWNER_SUBMISSION_NO_LEDGER';

    const gate = createReviewGate(({ index }) =>
      index === 0 ? { label: 'pi-sub', mode: 'wait' } : undefined,
    );
    onBarrier(t, () => gate.abortWaiters());

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      if (user.includes(directText)) {
        respondText(response, 'DIRECT_PI_REPLY');
        return;
      }
      respondText(response, 'CANDIDATE_BEFORE_DIRECT_PI_SUB');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');

    const req1 = submission(convId, 'Initial owner turn');
    await core.conversations.submit(req1);
    const handle = await gate.waitFor(undefined, { timeoutMs: GATE_WAIT_MS });

    // Submit directly to native Pi Durable conversation (bypassing Wivyn Admissions!) while review waits.
    // Pi Durable will abandon the continuation and place this submission under the SAME generationTaskId!
    const native = await convApi.resolve(convId);
    const rawSub = await native.submit(
      { type: 'input', content: directText, whenBusy: 'steer' },
      BACKGROUND_CONTEXT,
    );
    await gate.decide(handle, { kind: 'continue', text: continuation });
    await rawSub.wait(BACKGROUND_CONTEXT);
    await settled(core, convId);

    // 1. Direct Pi submission must stay classified as 'owner' (never suppressed as internalFeedback)!
    const items = await allItems(core, convId);
    const directItem = items.find(
      item => item.type === 'message' && item.role === 'owner' && item.text === directText,
    );
    assert.ok(directItem, 'genuine placed Pi submission absent from Admissions must remain visible as owner');

    // 2. wivyn.feedback continue decision must remain 'abandoned' (never falsely 'executed' by the direct Pi submission)!
    const fbs = await convApi.feedbackRecords(convId);
    assert.equal(fbs.length, 1);
    assert.equal(fbs[0]!.data.decision, 'continue');
    assert.equal(fbs[0]!.status, 'abandoned');
    assert.equal(fbs[0]!.continuationEntryId, undefined);

    // 3. Direct Pi submission must also remain visible in search messages as owner
    const { messages } = await convApi.messages(convId);
    assert.ok(
      messages.some(m => m.role === 'owner' && m.text === directText),
      'placed Pi submission must stay indexed as owner',
    );
  },
);

test(
  'M3.9: pagination, inclusive fork, real rewind.apply, and pre-M3 inherited ledger without answer preserve provenance and classification',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-page-fork-');
    const cap = createContextCapture();
    const continuation = 'Continue for pagination and fork.';
    const gate = createReviewGate(({ text }) =>
      text.includes('FORK_CANDIDATE') ? { label: 'pf', mode: 'continue', continuation } : undefined,
    );
    onBarrier(t, () => gate.abortWaiters());

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      if (user.includes('TURN_1_OWNER')) {
        respondText(response, 'FORK_CANDIDATE');
        return;
      }
      if (user.includes(continuation)) {
        respondText(response, 'FORK_FINAL');
        return;
      }
      if (user.includes('ROUTINE_TURN_2')) {
        respondText(response, 'ROUTINE_REPLY_2');
        return;
      }
      if (user.includes('BG_TURN_3')) {
        respondText(response, 'BG_REPLY_3');
        return;
      }
      respondText(response, 'TURN_4_REPLY');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');

    const req1 = submission(convId, 'TURN_1_OWNER');
    await core.conversations.submit(req1);
    await settled(core, convId);

    const req2Id = randomUUID();
    await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: req2Id,
      message: 'ROUTINE_TURN_2',
      routine: { automationId: 'auto-pf', runId: 'run-pf', name: 'PF Routine' },
    });
    await settled(core, convId);

    const req3Id = randomUUID();
    await convApi.admitInternalReport({
      conversationId: convId,
      requestId: req3Id,
      message: 'BG_TURN_3',
      report: { taskId: 'bg-pf', status: 'finished', kind: 'explorer', description: 'PF BG' },
    });
    await settled(core, convId);

    const req4 = submission(convId, 'TURN_4_OWNER');
    await core.conversations.submit(req4);
    await settled(core, convId);

    // 1. Pagination invariants for limit = 1, 2, 3
    const fullSnap = await core.conversations.snapshot({ conversationId: convId, page: { limit: 200 } });
    for (const limit of [1, 2, 3]) {
      const paged: typeof fullSnap.items = [];
      let before: number | undefined;
      while (true) {
        const snap = await core.conversations.snapshot({
          conversationId: convId,
          page: before === undefined ? { limit } : { before, limit },
        });
        paged.unshift(...snap.items);
        if (snap.page.before === null) break;
        before = snap.page.before;
      }
      assert.deepEqual(paged, fullSnap.items, `paginating with limit=${limit} must match full projection`);
    }

    // 2. Inclusive fork at req3
    const inclusiveFork = await core.conversations.fork({
      conversationId: convId,
      requestId: req3Id,
      title: 'Inclusive Fork',
    });
    const incNative = await convApi.resolve(inclusiveFork.conversationId);
    const incLedger = await cap.context.harness().snapshot(Admissions, incNative.id, BACKGROUND_CONTEXT);
    assert.equal(incLedger?.requests.length, 3);
    assert.ok(incLedger?.requests[0]?.inherited?.answer !== undefined, 'inherited.answer must be captured');
    assert.equal(incLedger?.requests[1]?.origin, 'routine');
    assert.deepEqual(incLedger?.requests[1]?.routine, {
      automationId: 'auto-pf',
      runId: 'run-pf',
      name: 'PF Routine',
    });
    assert.equal(incLedger?.requests[2]?.origin, 'backgroundTask');

    const incSnap = await core.conversations.snapshot({ conversationId: inclusiveFork.conversationId });
    assert.equal(
      incSnap.items.some(i => i.type === 'message' && i.role === 'owner' && i.text === continuation),
      false,
    );
    const incCand = incSnap.items.find(i => i.type === 'message' && i.text === 'FORK_CANDIDATE');
    const incFinal = incSnap.items.find(i => i.type === 'message' && i.text === 'FORK_FINAL');
    assert.ok(incCand && incCand.type === 'message' && incCand.answer === 'candidate');
    assert.ok(incFinal && incFinal.type === 'message' && incFinal.answer === 'final');
    assert.equal(incFinal.requestId, req1.requestId);
    assert.equal(incSnap.turns[1]!.provenance?.kind, 'routine');
    assert.equal(incSnap.turns[1]!.source, undefined);
    assert.equal(incSnap.turns[2]!.provenance?.kind, 'backgroundTask');
    assert.equal(incSnap.turns[2]!.source?.kind, 'backgroundTask');
    const incFbs = await convApi.feedbackRecords(inclusiveFork.conversationId);
    assert.equal(incFbs.length, 1);
    assert.equal(incFbs[0]!.status, 'executed');
    assert.equal((await convApi.requestResult(inclusiveFork.conversationId, req1.requestId)).reply, 'FORK_FINAL');

    // 3. Real rewind.preview + rewind.apply before req3 (keeps turn 1 continued + turn 2 routine; drops turn 3 & turn 4)
    const preview = await core.rewind.preview({ conversationId: convId, requestId: req3Id });
    const applied = await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: req3Id,
      previewToken: preview.previewToken,
      mode: 'conversation_only',
    });
    const rewoundId = applied.forkedConversationId;
    const rewindSnap = await core.conversations.snapshot({ conversationId: rewoundId });
    assert.equal(rewindSnap.turns.length, 2);
    assert.equal(rewindSnap.turns[1]!.provenance?.kind, 'routine');
    assert.equal(
      rewindSnap.items.some(i => i.type === 'message' && i.role === 'owner' && i.text === continuation),
      false,
    );
    const rewindFinal = rewindSnap.items.find(i => i.type === 'message' && i.text === 'FORK_FINAL');
    assert.ok(rewindFinal && rewindFinal.type === 'message' && rewindFinal.answer === 'final');
    assert.equal((await convApi.requestResult(rewoundId, req1.requestId)).reply, 'FORK_FINAL');

    // 4. Pre-M3 inherited ledger lacking `inherited.answer`: strip `answer` from forked Admissions and verify fallback!
    await incNative.commit(async tx => {
      const doc = await tx.doc(Admissions, incNative.id);
      for (const r of doc.requests) {
        if (r.inherited) delete r.inherited.answer;
      }
    }, BACKGROUND_CONTEXT);
    const legacyForkSnap = await core.conversations.snapshot({ conversationId: inclusiveFork.conversationId });
    const legacyCand = legacyForkSnap.items.find(i => i.type === 'message' && i.text === 'FORK_CANDIDATE');
    const legacyFinal = legacyForkSnap.items.find(i => i.type === 'message' && i.text === 'FORK_FINAL');
    assert.ok(legacyCand && legacyCand.type === 'message' && legacyCand.answer === 'candidate');
    assert.ok(legacyFinal && legacyFinal.type === 'message' && legacyFinal.answer === 'final');
    assert.equal(
      (await convApi.requestResult(inclusiveFork.conversationId, req1.requestId)).reply,
      'FORK_FINAL',
    );
    const legacyMsgs = await convApi.messages(inclusiveFork.conversationId);
    assert.ok(legacyMsgs.messages.some(m => m.role === 'wivyn' && m.text === 'FORK_FINAL'));
    assert.equal(legacyMsgs.messages.some(m => m.text === 'FORK_CANDIDATE'), false);
  },
);

test(
  'M3.10 (Findings 8 & 11): routine and background report provenance, recovery replay, inherited idempotency/conflicts, owner-speech timestamps, visibility, and dequeue rules',
  { timeout: LONG_TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-routine-bg-');
    let fakeNow = 10_000;
    const cap = createContextCapture();
    let releaseTool: () => void = () => {};
    const toolGate = new Promise<void>(r => {
      releaseTool = r;
    });
    onBarrier(t, () => releaseTool());
    let toolStarted = false;
    const workingActivities: Array<{ conversationId: string; ownerMessage?: boolean | undefined }> = [];

    const holdMod = defineModule(ctx => ({
      name: 'm3-routine-hold',
      tools: [
        {
          name: 'hold_for_queue',
          description: 'holds',
          parameters: Type.Object({}),
          async execute() {
            toolStarted = true;
            await toolGate;
            return { output: [{ type: 'text', text: 'held' }] };
          },
        },
      ],
      start() {
        ctx.use('conversations').onWorking((conversationId, working, activity) => {
          if (working) workingActivities.push({ conversationId, ownerMessage: activity?.ownerMessage });
        });
      },
    }));

    let providerCalls = 0;
    const server = await withGateway(t, (body, response) => {
      providerCalls++;
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('HOLD_FOR_QUEUE') && tools.length === 0) {
        respondTools(response, { id: 'c_q', name: 'hold_for_queue', arguments: {} });
        return;
      }
      respondText(response, `Replied to: ${user}`);
    });

    const coreRef = registerCoreRef(t);
    let core = coreRef.set(
      await scenarioCore(root, { env: server.env(), now: () => fakeNow, extra: [cap.module, holdMod] }),
    );
    const convId = await core.root();
    let convApi = cap.context.use('conversations');

    // 1. Hold conversation busy, queue a routine trigger and a background report, check queued provenance + dequeue rules
    const holdReq = submission(convId, 'HOLD_FOR_QUEUE');
    await core.conversations.submit(holdReq);
    await until(() => toolStarted);

    const queuedRoutineId = randomUUID();
    const queuedBgId = randomUUID();
    await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: queuedRoutineId,
      message: 'Queued routine check',
      mode: 'followUp',
      routine: { automationId: 'auto-q', runId: 'run-q', name: 'Queued Routine' },
    });
    await convApi.admitInternalReport({
      conversationId: convId,
      requestId: queuedBgId,
      message: 'Queued bg report',
      report: { taskId: 'bg-q', status: 'failed', kind: 'worker', description: 'BG Failed' },
    });

    const busySnap = await core.conversations.snapshot({ conversationId: convId });
    const qRoutine = busySnap.queued.find(q => q.requestId === queuedRoutineId);
    const qBg = busySnap.queued.find(q => q.requestId === queuedBgId);
    assert.ok(qRoutine);
    assert.equal(qRoutine.source, undefined, 'routine must omit wire source');
    assert.deepEqual(qRoutine.provenance, {
      kind: 'routine',
      automationId: 'auto-q',
      runId: 'run-q',
      name: 'Queued Routine',
    });
    assert.ok(qBg);
    assert.deepEqual(qBg.source, { kind: 'backgroundTask', taskId: 'bg-q', status: 'failed' });
    assert.deepEqual(qBg.provenance, { kind: 'backgroundTask', taskId: 'bg-q', status: 'failed' });

    const deqRoutine = await core.conversations.dequeue({ conversationId: convId, requestId: queuedRoutineId });
    assert.equal(deqRoutine.outcome, 'removed');
    await assert.rejects(
      () => core.conversations.dequeue({ conversationId: convId, requestId: queuedBgId }),
      /cannot_dequeue_report/,
    );

    releaseTool();
    await settled(core, convId);

    // 2. Owner-speech timestamp check (pulse workspace_activity.last_owner_at + onWorking.ownerMessage)
    const trackedPulseDb = trackDb(t, new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite')));
    const pulseDb = trackedPulseDb.db;
    const lastOwnerBefore = (
      pulseDb.prepare('SELECT last_owner_at FROM workspace_activity WHERE conversation_id = ?').get(convId) as
        | { last_owner_at?: number | null }
        | undefined
    )?.last_owner_at;
    assert.ok(typeof lastOwnerBefore === 'number', 'owner submit must record last_owner_at');

    fakeNow += 50_000;
    workingActivities.length = 0;
    const explicitRoutineId = randomUUID();
    const explicitRoutineMeta = { automationId: 'auto-idem', runId: 'run-idem', name: 'Idem Routine' };
    await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: explicitRoutineId,
      message: 'Explicit queued routine check',
      mode: 'followUp',
      routine: explicitRoutineMeta,
    });
    await settled(core, convId);

    const lastOwnerAfterRoutine = (
      pulseDb.prepare('SELECT last_owner_at FROM workspace_activity WHERE conversation_id = ?').get(convId) as
        | { last_owner_at?: number | null }
        | undefined
    )?.last_owner_at;
    assert.equal(
      lastOwnerAfterRoutine,
      lastOwnerBefore,
      'admitRoutineTrigger must not advance pulse last_owner_at',
    );
    assert.equal(
      workingActivities.some(a => a.conversationId === convId && a.ownerMessage === true),
      false,
      'admitRoutineTrigger must not emit ownerMessage: true',
    );

    // 3. Duplicate admission idempotency & conflict on ORIGINAL conversation (Finding 8)
    const callsBeforeRetry = providerCalls;
    const retryOrig = await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: explicitRoutineId,
      message: 'Explicit queued routine check',
      mode: 'followUp',
      routine: explicitRoutineMeta,
    });
    assert.equal(retryOrig.durable, true);
    assert.equal(providerCalls, callsBeforeRetry, 'matching routine retry must not start a new run');

    await assert.rejects(
      () =>
        convApi.admitRoutineTrigger({
          conversationId: convId,
          requestId: explicitRoutineId,
          message: 'DIFFERENT_MESSAGE',
          mode: 'followUp',
          routine: explicitRoutineMeta,
        }),
      /request_id_conflict/,
    );
    await assert.rejects(
      () =>
        convApi.admitRoutineTrigger({
          conversationId: convId,
          requestId: explicitRoutineId,
          message: 'Explicit queued routine check',
          mode: 'steer',
          routine: explicitRoutineMeta,
        }),
      /request_id_conflict/,
    );

    // 4. Inherited routine & internal report idempotency + conflict on FORKED conversation (Finding 8)
    const forked = await core.conversations.fork({
      conversationId: convId,
      requestId: explicitRoutineId,
      title: 'Fork With Inherited Routine And Report',
    });
    const forkNative = await convApi.resolve(forked.conversationId);
    const forkLedger = await cap.context.harness().snapshot(Admissions, forkNative.id, BACKGROUND_CONTEXT);
    const inheritedRoutineRow = forkLedger?.requests.find(r => r.requestId === explicitRoutineId);
    assert.equal(inheritedRoutineRow?.mode, 'followUp', 'fork must preserve mode on inherited routine');

    const callsBeforeForkRetry = providerCalls;
    const retryForkRoutine = await convApi.admitRoutineTrigger({
      conversationId: forked.conversationId,
      requestId: explicitRoutineId,
      message: 'Explicit queued routine check',
      mode: 'followUp',
      routine: explicitRoutineMeta,
    });
    assert.equal(retryForkRoutine.durable, true);
    assert.equal(providerCalls, callsBeforeForkRetry, 'matching inherited routine retry must not re-admit or run');

    await assert.rejects(
      () =>
        convApi.admitRoutineTrigger({
          conversationId: forked.conversationId,
          requestId: explicitRoutineId,
          message: 'CONFLICT_ON_FORK',
          mode: 'followUp',
          routine: explicitRoutineMeta,
        }),
      /request_id_conflict/,
    );

    const retryForkBg = await convApi.admitInternalReport({
      conversationId: forked.conversationId,
      requestId: queuedBgId,
      message: 'Queued bg report',
      report: { taskId: 'bg-q', status: 'failed', kind: 'worker', description: 'BG Failed' },
    });
    assert.equal(retryForkBg.durable, true);
    assert.equal(providerCalls, callsBeforeForkRetry, 'matching inherited report retry must not re-admit or run');

    await assert.rejects(
      () =>
        convApi.admitInternalReport({
          conversationId: forked.conversationId,
          requestId: queuedBgId,
          message: 'MISMATCHED_BG_REPORT',
          report: { taskId: 'bg-q', status: 'failed', kind: 'worker', description: 'BG Failed' },
        }),
      /request_id_conflict/,
    );

    // 5. Real automation creating a brand-new conversation -> visible in conversations.list() + routine provenance
    const auto = await core.automations.create({
      name: 'Fresh Routine Conv',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Fresh routine check',
      respectQuietHours: false,
    });
    const run = await core.automations.runNow({ id: auto.id });
    assert.equal(run.status, 'succeeded');
    assert.ok(run.conversationId);
    assert.ok(
      (await core.conversations.list({})).conversations.some(c => c.conversationId === run.conversationId),
      'routine conversation must stay visible in owner conversation list',
    );

    // 6. Unsubmitted routine recovery replay across restart!
    const unsubmittedRoutineId = randomUUID();
    const unsubmittedConvId = randomUUID();
    await core.conversations.create({ conversationId: unsubmittedConvId });
    const unsubNative = await convApi.resolve(unsubmittedConvId);
    await unsubNative.commit(async tx => {
      const doc = await tx.doc(Admissions, unsubNative.id);
      doc.requests.push({
        requestId: unsubmittedRoutineId,
        admittedAt: fakeNow,
        message: 'UNSUBMITTED_ROUTINE_REPLAY',
        origin: 'routine',
        routine: { automationId: 'auto-rec', runId: 'run-rec', name: 'Recovered Routine' },
      });
    }, BACKGROUND_CONTEXT);

    trackedPulseDb.close();
    await coreRef.close();

    const cap2 = createContextCapture();
    core = coreRef.set(await openCore(root, { env: server.env(), extra: [cap2.module] }));
    convApi = cap2.context.use('conversations');
    await settled(core, unsubmittedConvId);

    const recSnap = await core.conversations.snapshot({ conversationId: unsubmittedConvId });
    assert.equal(recSnap.turns.length, 1);
    assert.equal(recSnap.turns[0]!.status, 'answered');
    assert.equal(recSnap.turns[0]!.source, undefined);
    assert.deepEqual(recSnap.turns[0]!.provenance, {
      kind: 'routine',
      automationId: 'auto-rec',
      runId: 'run-rec',
      name: 'Recovered Routine',
    });
    const recNative = await convApi.resolve(unsubmittedConvId);
    const recEntries = (await recNative.entries({ order: 'ascending' }, 20, undefined, BACKGROUND_CONTEXT)).items;
    assert.equal(
      recEntries[0]?.kind,
      ROUTINE_TRIGGER_ENTRY_KIND,
      'recovery replay must submit unsubmitted routines as wivyn.routine-trigger',
    );

    // Verify background task report entry kind and dual source+provenance on settled root conversation
    const rootSnap = await core.conversations.snapshot({ conversationId: convId });
    const bgTurn = rootSnap.turns.find(turn => turn.requestId === queuedBgId);
    assert.deepEqual(bgTurn?.source, { kind: 'backgroundTask', taskId: 'bg-q', status: 'failed' });
    assert.deepEqual(bgTurn?.provenance, { kind: 'backgroundTask', taskId: 'bg-q', status: 'failed' });
    const rootNative = await convApi.resolve(convId);
    const rootEntries = (await rootNative.entries({ order: 'ascending' }, 50, undefined, BACKGROUND_CONTEXT)).items;
    assert.ok(rootEntries.some(e => e.kind === TASK_REPORT_ENTRY_KIND));
  },
);

test(
  'M3.12 (Finding 12): oversized feedback diagnostic metadata is bounded before append and parsed cleanly by classifyEntries',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-oversized-fb-');
    const cap = createContextCapture();
    const oversizedProducer = 'P'.repeat(FEEDBACK_METADATA_LIMITS.producer + 50);
    const oversizedReason = 'R'.repeat(FEEDBACK_METADATA_LIMITS.reason + 200);
    const oversizedSummary = 'S'.repeat(FEEDBACK_METADATA_LIMITS.summary + 500);

    const gate = createReviewGate(
      ({ index }) =>
        index === 0
          ? {
              label: 'oversized',
              mode: 'continue',
              continuation: 'Continue after oversized metadata.',
              reason: oversizedReason,
              summary: oversizedSummary,
            }
          : undefined,
      { producer: oversizedProducer },
    );
    onBarrier(t, () => gate.abortWaiters());

    const server = await withGateway(t, (body, response) => {
      if (lastUserText(body).includes('Continue after oversized metadata.')) {
        respondText(response, 'FINAL_OVERSIZED');
        return;
      }
      respondText(response, 'CANDIDATE_OVERSIZED');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, gate.module] }),
    );
    const convId = await core.root();
    const req = submission(convId, 'Trigger oversized metadata');
    await core.conversations.submit(req);
    await settled(core, convId);

    const fbs = await cap.context.use('conversations').feedbackRecords(convId);
    assert.equal(fbs.length, 1, 'oversized feedback metadata must be bounded instead of silently dropped');
    assert.equal(fbs[0]!.data.producer.length, FEEDBACK_METADATA_LIMITS.producer);
    assert.equal(fbs[0]!.data.reason?.length, FEEDBACK_METADATA_LIMITS.reason);
    assert.equal(fbs[0]!.data.summary?.length, FEEDBACK_METADATA_LIMITS.summary);
    assert.equal(fbs[0]!.status, 'executed');
  },
);

test(
  'M3.unit: classifyEntries keeps legacy un-admitted pi.user without byTaskId visible as owner',
  { timeout: 10_000 },
  () => {
    const entries = [
      {
        id: 1 as never,
        conversationId: 1 as never,
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Legacy unattributed message', timestamp: 1_000 }],
      },
      {
        id: 2 as never,
        conversationId: 1 as never,
        kind: FEEDBACK_ENTRY_KIND,
        data: { malformed: true },
      },
    ];
    const classified = classifyEntries(entries as never, { requests: [] });
    assert.equal(classified.inputKindByEntry.get(1 as never), 'owner');
    assert.equal(classified.internalFeedbackEntryIds.size, 0);
    assert.equal(classified.feedbackRecords.length, 0);
  },
);

test(
  'M3.bg-long-narration (Round-2 Finding 1): background task summary preserves settled final answer when preceding narration exceeds MAX_SUMMARY_CHARS',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-bg-narration-');
    const cap = createContextCapture();
    const longNarration = 'INVESTIGATION_NARRATION_BLOCK_'.repeat(130); // 3,900 chars > MAX_SUMMARY_CHARS (3,500)
    const finalMarker = 'UNIQUE_BG_FINAL_FINDING_9412';

    const probeMod = defineModule(() => ({
      name: 'm3-bg-probe',
      tools: [
        {
          name: 'bg_inspect',
          description: 'returns inspection note',
          parameters: Type.Object({ target: Type.String() }),
          async execute() {
            return { output: [{ type: 'text', text: 'inspection_ok' }] };
          },
        },
      ],
    }));

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('DISPATCH_LONG_BG') && tools.length === 0) {
        respondTools(response, {
          id: 'bg-long-1',
          name: SPAWN_AGENT_TOOL,
          arguments: {
            task_name: 'long_bg_child',
            message: 'CHILD_LONG_BG_PROMPT',
          },
        });
        return;
      }
      if (user.includes('DISPATCH_LONG_BG') && tools.length > 0) {
        respondText(response, 'Started background investigation.');
        return;
      }
      if (user.includes('CHILD_LONG_BG_PROMPT') && tools.length === 0) {
        respondNarrationAndTool(response, longNarration, {
          id: 'bg-tool-1',
          name: 'bg_inspect',
          arguments: { target: 'logs' },
        });
        return;
      }
      if (user.includes('CHILD_LONG_BG_PROMPT') && tools.length > 0) {
        respondText(response, finalMarker);
        return;
      }
      respondText(response, 'Parent acknowledged background report.');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, probeMod] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');
    const taskApi = cap.context.use('task');

    await core.conversations.submit(submission(convId, 'DISPATCH_LONG_BG'));
    await until(
      () => {
        const task = taskApi.listTasks(convId)[0];
        return Boolean(task && task.status === 'completed' && task.reportedAt !== null);
      },
      'background task did not finish and report',
    );
    await settled(core, convId);

    // Ordinary requestResult.reply keeps narration + final answer; finalAnswer exposes settled answer separately.
    const children = await convApi.childrenOf(convId);
    assert.equal(children.length, 1);
    const childId = children[0]!;
    const childReqId = (await convApi.requestIds(childId))[0]!;
    const childResult = await convApi.requestResult(childId, childReqId);
    assert.equal(childResult.status, 'answered');
    assert.ok(childResult.reply.length > 3_500, 'ordinary reply preserves long narration');
    assert.ok(childResult.reply.includes('INVESTIGATION_NARRATION_BLOCK_'));
    assert.ok(childResult.reply.includes(finalMarker));
    assert.equal(childResult.finalAnswer, finalMarker);

    // Background summary & parent report preserve the final finding despite >3,500 chars of narration.
    const bgTask = taskApi.listTasks(convId)[0]!;
    assert.ok(
      bgTask.resultSummary?.includes(finalMarker),
      'background task resultSummary must preserve the settled final finding',
    );
    const parentItems = await allItems(core, convId);
    const reportItem = parentItems.find(
      item => item.type === 'message' && item.source?.kind === 'backgroundTask',
    );
    assert.ok(reportItem && reportItem.type === 'message');
    assert.ok(
      reportItem.text.includes(finalMarker),
      'delivered background task report must contain the settled final finding',
    );
  },
);

test(
  'M3.pi-post-tools-steer (Round-2 Findings 2 & 6): direct Pi steer at postTools bounds request spans across delivery, transcript, evidence, introspection, and search, while passive writes do not',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-pi-posttools-');
    const cap = createContextCapture();
    let releaseTool: () => void = () => {};
    const toolGate = new Promise<void>(r => {
      releaseTool = r;
    });
    onBarrier(t, () => releaseTool());
    let toolStarted = false;

    const toolMod = defineModule(() => ({
      name: 'm3-pi-posttools-mod',
      tools: [
        {
          name: 'pi_hold_tool',
          description: 'holds until released',
          parameters: Type.Object({}),
          async execute() {
            toolStarted = true;
            await toolGate;
            return { output: [{ type: 'text', text: 'pi_hold_done' }] };
          },
        },
      ],
    }));

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('ORIG_POSTTOOLS_A') && tools.length === 0) {
        respondNarrationAndTool(response, 'NARRATION_FOR_A_9201', {
          id: 'pt-1',
          name: 'pi_hold_tool',
          arguments: {},
        });
        return;
      }
      if (user.includes('DIRECT_PI_STEER_B_9203')) {
        respondText(response, 'DIRECT_PI_STEER_FINAL_9204');
        return;
      }
      if (user.includes('DIRECT_PI_AFTER_ANSWERED_C_9205')) {
        respondText(response, 'DIRECT_PI_FOLLOWUP_REPLY_9206');
        return;
      }
      respondText(response, 'UNEXPECTED_REPLY');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(
      await scenarioCore(root, { env: server.env(), extra: [cap.module, toolMod] }),
    );
    const convId = await core.root();
    const convApi = cap.context.use('conversations');
    const native = await convApi.resolve(convId);

    const reqA = submission(convId, 'ORIG_POSTTOOLS_A');
    await core.conversations.submit(reqA);
    await until(() => toolStarted, 'hold tool did not start');

    // Queue a passive write submission first (must NOT create a request boundary) and a direct Pi steer input.
    const writeSub = await native.submit(
      {
        type: 'write',
        entry: {
          kind: 'wivyn.test-note',
          model: [{ role: 'user', content: 'PASSIVE_WRITE_NOTE_9202', timestamp: Date.now() }],
        },
      },
      BACKGROUND_CONTEXT,
    );
    const steerSub = await native.submit(
      { type: 'input', content: 'DIRECT_PI_STEER_B_9203', whenBusy: 'steer' },
      BACKGROUND_CONTEXT,
    );
    releaseTool();

    await writeSub.wait(BACKGROUND_CONTEXT);
    await steerSub.wait(BACKGROUND_CONTEXT);
    await settled(core, convId);

    // Also submit a direct Pi input AFTER the answered Wivyn request to verify Finding 6 settlement indexing.
    const directFollowup = await native.submit(
      { type: 'input', content: 'DIRECT_PI_AFTER_ANSWERED_C_9205' },
      BACKGROUND_CONTEXT,
    );
    await directFollowup.wait(BACKGROUND_CONTEXT);
    await settled(core, convId);

    const entries = (await native.entries({ order: 'ascending' }, 100, undefined, BACKGROUND_CONTEXT)).items;
    const steerEntry = entries.find(
      e => e.kind === 'pi.user' && JSON.stringify(e.model ?? []).includes('DIRECT_PI_STEER_B_9203'),
    );
    assert.ok(steerEntry, 'direct Pi steer entry must exist in log');

    // 1. Delivery (requestResult): A must be bounded before direct Pi steer B and must NOT include B's final answer.
    const resA = await convApi.requestResult(convId, reqA.requestId);
    assert.equal(resA.status, 'answered');
    assert.equal(resA.reply, 'NARRATION_FOR_A_9201');
    assert.ok(!resA.reply.includes('DIRECT_PI_STEER_FINAL_9204'));
    assert.equal(resA.toolResults.length, 1);

    // 2. Transcript: A keeps reqA, B resets requestId to null, final answers are tagged 'final'.
    const items = await allItems(core, convId);
    const steerItem = items.find(
      i => i.type === 'message' && i.role === 'owner' && i.text === 'DIRECT_PI_STEER_B_9203',
    );
    assert.ok(steerItem && steerItem.type === 'message');
    assert.equal(steerItem.requestId, null);
    const steerFinalItem = items.find(
      i => i.type === 'message' && i.role === 'wivyn' && i.text === 'DIRECT_PI_STEER_FINAL_9204',
    );
    assert.ok(steerFinalItem && steerFinalItem.type === 'message');
    assert.equal(steerFinalItem.requestId, null);
    assert.equal(steerFinalItem.answer, 'final');
    const followupFinalItem = items.find(
      i => i.type === 'message' && i.role === 'wivyn' && i.text === 'DIRECT_PI_FOLLOWUP_REPLY_9206',
    );
    assert.ok(followupFinalItem && followupFinalItem.type === 'message');
    assert.equal(followupFinalItem.answer, 'final');

    // 3. Evidence: A's evidence turn stops before direct Pi steer B.
    const evidence = await convApi.evidenceTurns(convId);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]!.requestId, reqA.requestId);
    assert.equal(evidence[0]!.owner, 'ORIG_POSTTOOLS_A');
    assert.equal(evidence[0]!.wivyn, 'NARRATION_FOR_A_9201');
    assert.ok(!evidence[0]!.wivyn.includes('DIRECT_PI_STEER_FINAL_9204'));

    // 4. Introspection (settledRuns): A's settled run stops strictly before B's entry.
    const runs = await convApi.settledRuns(convId);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.requestId, reqA.requestId);
    assert.ok(runs[0]!.throughEntry < steerEntry.id, 'settled run throughEntry must stop before direct Pi steer');
    assert.equal(runs[0]!.wivyn, 'NARRATION_FOR_A_9201');
    assert.ok(!runs[0]!.text.includes('DIRECT_PI_STEER_B_9203'));
    assert.ok(!runs[0]!.text.includes('DIRECT_PI_STEER_FINAL_9204'));

    // 5. Search (messagesOf & session_search): indexes direct Pi inputs and their settled answers, never narration.
    const { messages } = await convApi.messages(convId);
    const ownerTexts = messages.filter(m => m.role === 'owner').map(m => m.text);
    const wivynTexts = messages.filter(m => m.role === 'wivyn').map(m => m.text);
    assert.ok(ownerTexts.includes('ORIG_POSTTOOLS_A'));
    assert.ok(ownerTexts.includes('DIRECT_PI_STEER_B_9203'));
    assert.ok(ownerTexts.includes('DIRECT_PI_AFTER_ANSWERED_C_9205'));
    assert.ok(wivynTexts.includes('DIRECT_PI_STEER_FINAL_9204'));
    assert.ok(
      wivynTexts.includes('DIRECT_PI_FOLLOWUP_REPLY_9206'),
      'direct Pi answer following an answered Wivyn request must be indexed in search',
    );
    assert.ok(!wivynTexts.includes('NARRATION_FOR_A_9201'), 'tool narration must stay excluded from search');

    // 6. Finding 6 unit checks: unverified assistant after failed/cancelled request is excluded;
    // documented pre-M3 legacy inherited answered request without answerEntryId remains indexed.
    const synthEntries: EntryRecord[] = [
      {
        id: 1 as EntryId,
        conversationId: 1 as EntryRecord['conversationId'],
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Failed req', timestamp: 1_000 }],
      },
      {
        id: 2 as EntryId,
        conversationId: 1 as EntryRecord['conversationId'],
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'UNVERIFIED_AFTER_FAIL' }],
            api: 'openai-completions',
            provider: 'test',
            model: 'test',
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: 1_500,
          },
        ],
      },
      {
        id: 3 as EntryId,
        conversationId: 1 as EntryRecord['conversationId'],
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Legacy answered req', timestamp: 2_000 }],
      },
      {
        id: 4 as EntryId,
        conversationId: 1 as EntryRecord['conversationId'],
        kind: 'pi.assistant',
        model: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'LEGACY_ANSWERED_WITHOUT_EXPLICIT_ID' }],
            api: 'openai-completions',
            provider: 'test',
            model: 'test',
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: 2_500,
          },
        ],
      },
    ];
    const synthMsgs = messagesOf(synthEntries, [
      { requestId: randomUUID(), message: 'Failed req', status: 'failed', entry: 1 as EntryId },
      { requestId: randomUUID(), message: 'Legacy answered req', status: 'answered', entry: 3 as EntryId },
    ]);
    assert.equal(
      synthMsgs.some(m => m.text.includes('UNVERIFIED_AFTER_FAIL')),
      false,
      'unverified assistant entry after failed request must never be indexed',
    );
    assert.equal(
      synthMsgs.some(m => m.role === 'wivyn' && m.text === 'LEGACY_ANSWERED_WITHOUT_EXPLICIT_ID'),
      true,
      'documented pre-M3 legacy answered request without answerEntryId remains indexed',
    );
  },
);

test(
  'M3.compaction-adversarial (Round-2 Finding 3): compaction alignment rejects ambiguous identical text/timestamps across origins and emits [input] / [assistant_progress] without guessing',
  { timeout: 10_000 },
  () => {
    const sharedText = 'IDENTICAL_ORIGIN_TEXT_555';
    const sharedTs = 10_000;
    const ownerMsg: Message = { role: 'user', content: sharedText, timestamp: sharedTs };
    const contMsg: Message = { role: 'user', content: sharedText, timestamp: sharedTs };
    const candMsg: Message = {
      role: 'assistant',
      content: [{ type: 'text', text: 'CANDIDATE_ADV_555' }],
      api: 'openai-completions',
      provider: 'test',
      model: 'test',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: 10_001,
    };
    const finalMsg: Message = {
      ...candMsg,
      content: [{ type: 'text', text: 'FINAL_ADV_555' }],
      timestamp: 10_002,
    };

    const eOwner: EntryRecord = {
      id: 1 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      model: [ownerMsg],
    };
    const eCand: EntryRecord = {
      id: 2 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.assistant',
      byTaskId: 77 as NonNullable<EntryRecord['byTaskId']>,
      model: [candMsg],
    };
    const eCont: EntryRecord = {
      id: 3 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      byTaskId: 77 as NonNullable<EntryRecord['byTaskId']>,
      model: [contMsg],
    };
    const eFinal: EntryRecord = {
      id: 4 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.assistant',
      byTaskId: 77 as NonNullable<EntryRecord['byTaskId']>,
      model: [finalMsg],
    };
    const baseEntries = [eOwner, eCand, eCont, eFinal];
    const reqId = randomUUID();
    const classification = classifyEntries(baseEntries, {
      requests: [
        {
          requestId: reqId,
          status: 'answered',
          entry: 1 as EntryId,
          answerEntryId: 4 as EntryId,
        },
      ],
    });
    assert.equal(classification.inputKindByEntry.get(1 as EntryId), 'owner');
    assert.equal(classification.inputKindByEntry.get(3 as EntryId), 'internalFeedback');

    // Case 1: Cloned compaction.messages where owner entry 1 was omitted, but allEntries is stale (missing omit edit).
    // Must NEVER guess entry 1 ([user]) from identical text+timestamp!
    const staleCloned = cleanCompactionTranscript(
      {
        entries: baseEntries,
        messages: [structuredClone(contMsg), structuredClone(finalMsg)],
      },
      { classification, allEntries: baseEntries },
    );
    assert.ok(!staleCloned.includes(`[user] ${sharedText}`), 'must never guess [user] on stale/ambiguous alignment');
    assert.ok(staleCloned.includes(`[input] ${sharedText}`), 'unresolved user message must fall back to [input]');
    assert.ok(
      !staleCloned.includes('[assistant] FINAL_ADV_555'),
      'unresolved assistant message must not assert [assistant]',
    );
    assert.ok(staleCloned.includes('[assistant_progress] FINAL_ADV_555'));

    // Case 2: Exact object references from Pi Durable survive stale allEntries without guessing.
    const staleExactRef = cleanCompactionTranscript(
      {
        entries: baseEntries,
        messages: [contMsg, finalMsg],
      },
      { classification, allEntries: baseEntries },
    );
    assert.ok(staleExactRef.includes(`[internal_feedback] ${sharedText}`));
    assert.ok(!staleExactRef.includes(`[user] ${sharedText}`));
    assert.ok(staleExactRef.includes('[assistant] FINAL_ADV_555'));

    // Case 3: Conflicting omission + replacement edits between compaction range and post-range allEntries with cloned messages.
    // Adjacent owner steer (id 3) and internalFeedback continuation (id 4) share identical text & timestamp after candidate (id 2).
    const eOwnerSteer: EntryRecord = {
      id: 3 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      model: [{ role: 'user', content: sharedText, timestamp: sharedTs }],
    };
    const eContAdj: EntryRecord = {
      id: 4 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.user',
      byTaskId: 77 as NonNullable<EntryRecord['byTaskId']>,
      model: [{ role: 'user', content: sharedText, timestamp: sharedTs }],
    };
    const eFinalAdj: EntryRecord = {
      id: 5 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'pi.assistant',
      byTaskId: 77 as NonNullable<EntryRecord['byTaskId']>,
      model: [finalMsg],
    };
    const eOmitSteer: EntryRecord = {
      id: 6 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'wivyn.forget',
      edits: [{ target: 3 as EntryId, action: 'omit' }],
    };
    const ePostConflict: EntryRecord = {
      id: 7 as EntryId,
      conversationId: 1 as EntryRecord['conversationId'],
      kind: 'wivyn.forget',
      edits: [
        { target: 3 as EntryId, action: 'replace', messages: [{ role: 'user', content: sharedText, timestamp: sharedTs }] },
        { target: 4 as EntryId, action: 'omit' },
      ],
    };
    const adjEntries = [eOwner, eCand, eOwnerSteer, eContAdj, eFinalAdj, eOmitSteer];
    const adjClassification = classifyEntries(adjEntries, {
      requests: [
        { requestId: reqId, status: 'answered', entry: 1 as EntryId, answerEntryId: 5 as EntryId },
        { requestId: randomUUID(), status: 'answered', entry: 3 as EntryId, answerEntryId: 5 as EntryId },
      ],
    });
    assert.equal(adjClassification.inputKindByEntry.get(3 as EntryId), 'owner');
    assert.equal(adjClassification.inputKindByEntry.get(4 as EntryId), 'internalFeedback');
    const conflicting = cleanCompactionTranscript(
      {
        entries: adjEntries,
        messages: [
          structuredClone(ownerMsg),
          structuredClone(candMsg),
          { role: 'user', content: sharedText, timestamp: sharedTs },
          structuredClone(finalMsg),
        ],
      },
      { classification: adjClassification, allEntries: [...adjEntries, ePostConflict] },
    );
    assert.equal(
      conflicting.split(`[user] ${sharedText}`).length - 1,
      1,
      'only unambiguously aligned entry 1 may emit [user]; conflicting entry 3 vs 4 must NOT emit [user]',
    );
    assert.ok(conflicting.includes(`[input] ${sharedText}`), 'conflicting edit snapshots must emit [input]');

    // Case 4: Same count and roles as entries, but content replaced/mismatched -> old role-only tryAlign would misalign!
    const roleMatchDiffContent = cleanCompactionTranscript(
      {
        entries: [eOwner, eFinal],
        messages: [
          { role: 'user', content: 'DIFFERENT_TEXT_NOT_IN_ENTRY', timestamp: sharedTs },
          structuredClone(finalMsg),
        ],
      },
      { classification, allEntries: [eOwner, eFinal] },
    );
    assert.ok(!roleMatchDiffContent.includes('[user] DIFFERENT_TEXT_NOT_IN_ENTRY'));
    assert.ok(roleMatchDiffContent.includes('[input] DIFFERENT_TEXT_NOT_IN_ENTRY'));
  },
);

test(
  'M3.child-delegation (Round-2 Finding 5): sync and background child delegation prompts stay excluded from owner evidence, search messages, and [user] compaction',
  { timeout: TEST_TIMEOUT_MS },
  async t => {
    const root = await withTempRoot(t, 'wivyn-m3-child-delegation-');
    const cap = createContextCapture();
    const syncPrompt = 'SYNC_DELEGATION_PROMPT_661';
    const bgPrompt = 'BG_DELEGATION_PROMPT_663';

    const server = await withGateway(t, (body, response) => {
      const user = lastUserText(body);
      const tools = toolTextsAfterLastUser(body);
      if (user.includes('RUN_BOTH_CHILDREN') && tools.length === 0) {
        respondTools(
          response,
          {
            id: 'sync-child-1',
            name: SPAWN_AGENT_TOOL,
            arguments: {
              task_name: 'sync_child_1',
              message: syncPrompt,
            },
          },
          {
            id: 'bg-child-1',
            name: SPAWN_AGENT_TOOL,
            arguments: {
              task_name: 'bg_child_1',
              message: bgPrompt,
            },
          },
        );
        return;
      }
      if (user.includes('RUN_BOTH_CHILDREN') && tools.length > 0) {
        respondText(response, 'Parent finished spawning both children.');
        return;
      }
      if (user.includes(syncPrompt)) {
        respondText(response, 'SYNC_CHILD_ANSWER_662');
        return;
      }
      if (user.includes(bgPrompt)) {
        respondText(response, 'BG_CHILD_ANSWER_664');
        return;
      }
      respondText(response, 'Parent acked background report.');
    });

    const coreRef = registerCoreRef(t);
    const core = coreRef.set(await scenarioCore(root, { env: server.env(), extra: [cap.module] }));
    const convId = await core.root();
    const convApi = cap.context.use('conversations');
    const taskApi = cap.context.use('task');

    await core.conversations.submit(submission(convId, 'RUN_BOTH_CHILDREN'));
    await until(
      () => taskApi.listTasks(convId).filter(item => item.status === 'completed').length === 2,
      'bg children did not finish',
    );
    await settled(core, convId);

    const childIds = await convApi.childrenOf(convId);
    assert.equal(childIds.length, 2, 'expected both sync and background child conversations');

    for (const childId of childIds) {
      // Wire compatibility: snapshot still parses cleanly and does not mutate `source`.
      const snap = await core.conversations.snapshot({ conversationId: childId });
      assert.equal(snap.turns.length, 1);
      assert.equal(snap.turns[0]!.source, undefined);

      // Search messages: opening child delegation prompt must NOT be indexed as owner; final answer stays wivyn.
      const { messages } = await convApi.messages(childId);
      assert.equal(
        messages.some(m => m.role === 'owner'),
        false,
        `child ${childId}: delegation prompt must not appear as owner in messages()`,
      );
      assert.equal(
        messages.some(m => m.role === 'wivyn' && (m.text === 'SYNC_CHILD_ANSWER_662' || m.text === 'BG_CHILD_ANSWER_664')),
        true,
        `child ${childId}: settled child answer remains indexable as wivyn`,
      );

      // Evidence turns & settledRuns: child prompt must never populate owner testimony.
      const evidence = await convApi.evidenceTurns(childId);
      assert.equal(evidence.length, 1);
      assert.equal(evidence[0]!.owner, '', `child ${childId}: delegation prompt must stay out of evidence owner`);
      assert.equal((await convApi.settledRuns(childId)).length, 0);

      // Compaction: child prompt labeled [delegation], NEVER [user].
      const childNative = await convApi.resolve(childId);
      const resolved = await convApi.classifyNativeConversation(childNative.id);
      assert.ok(resolved);
      const compacted = cleanEntriesTranscript(resolved.allEntries, resolved.classification, resolved.allEntries);
      assert.ok(
        compacted.includes('[delegation] '),
        `child ${childId}: compaction must label opening prompt [delegation]`,
      );
      assert.ok(
        !compacted.includes('[user] '),
        `child ${childId}: compaction must never label child prompt [user]`,
      );
    }
  },
);
