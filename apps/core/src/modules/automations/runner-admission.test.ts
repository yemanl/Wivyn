import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TASK_TOOL, TaskDetailsSchema } from '@wivyn/protocol';
import { defineModule, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import { chunk, gateway, openCore, streamed, toolCalls, until } from '../../testing/core.js';

function lengthText(text: string) {
  return chunk({ role: 'assistant', content: text }) + chunk({}, 'length') + 'data: [DONE]\n\n';
}

function lengthToolCall(call: { id: string; name: string; rawArguments: string }, prefixText?: string) {
  const prefix = prefixText ? chunk({ role: 'assistant', content: prefixText }) : '';
  return (
    prefix +
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.rawArguments },
        },
      ],
    }) +
    chunk({}, 'length') +
    'data: [DONE]\n\n'
  );
}

function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
  const user = [...messages].reverse().find(m => m.role === 'user');
  if (!user) return '';
  if (typeof user.content === 'string') return user.content;
  if (Array.isArray(user.content)) {
    const first = user.content.find(
      (b): b is { type: string; text?: string } =>
        typeof b === 'object' && b !== null && 'type' in b && b.type === 'text',
    );
    return first?.text ?? '';
  }
  return '';
}

test('automation agent runs (new and existing conversation) go through admission ledger and are not pulse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-admit-'));
  const model = await gateway((body, response) => {
    const text = lastUserText(body.messages);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed(`Automation result for: ${text}`));
  });

  let ctx!: ModuleContext;
  let core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-admit',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // 1. New automation conversation (conversationId omitted)
    const freshAuto = await core.automations.create({
      name: 'Morning Health Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Check build status',
      respectQuietHours: false,
    });
    const freshRun = await core.automations.runNow({ id: freshAuto.id });
    assert.equal(freshRun.status, 'succeeded');
    assert.ok(freshRun.conversationId);
    assert.equal(freshRun.summary, 'Automation result for: Check build status');

    const listed = await core.conversations.list({});
    const createdMeta = listed.conversations.find(c => c.conversationId === freshRun.conversationId);
    assert.ok(createdMeta, 'new automation conversation must be visible in conversations.list()');
    assert.equal(createdMeta.title, 'Morning Health Check');

    const workspace = (await ctx.use('conversations').workspaces()).find(
      w => w.conversationId === freshRun.conversationId,
    );
    assert.ok(workspace);
    assert.notEqual(workspace.origin, 'pulse');
    assert.equal((await core.pulse.explorations({})).explorations.length, 0);

    const freshRequestIds = await ctx.use('conversations').requestIds(freshRun.conversationId);
    assert.equal(freshRequestIds.length, 1);
    const freshSnap = await core.conversations.snapshot({ conversationId: freshRun.conversationId });
    assert.equal(freshSnap.turns.length, 1);
    assert.equal(freshSnap.turns[0]!.requestId, freshRequestIds[0]);
    assert.equal(freshSnap.turns[0]!.status, 'answered');

    // 2. Existing owner conversation (root conversation) gets an admitted request
    const rootId = await core.root();
    const existingAuto = await core.automations.create({
      name: 'Existing Thread Check',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Report status in existing conversation',
      conversationId: rootId,
      respectQuietHours: false,
    });
    const existingRun = await core.automations.runNow({ id: existingAuto.id });
    assert.equal(existingRun.status, 'succeeded');
    assert.equal(existingRun.conversationId, rootId);
    assert.equal(existingRun.summary, 'Automation result for: Report status in existing conversation');

    const rootRequestIds = await ctx.use('conversations').requestIds(rootId);
    assert.equal(rootRequestIds.length, 1);
    const rootSnap = await core.conversations.snapshot({ conversationId: rootId });
    assert.equal(rootSnap.turns.length, 1);
    assert.equal(rootSnap.turns[0]!.requestId, rootRequestIds[0]);
    assert.equal(rootSnap.turns[0]!.status, 'answered');

    // Survives restart without pulse aborting the automation conversation
    await core.close();
    core = await openCore(root, { env: model.env() });
    const listedAfter = await core.conversations.list({});
    assert.ok(listedAfter.conversations.some(c => c.conversationId === freshRun.conversationId));
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automation agent run records failed on provider failure and on cancelled/aborted turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-fail-'));
  let mode: 'fail' | 'hold' = 'fail';
  let calls = 0;

  const heldResponses = new Set<import('node:http').ServerResponse>();
  const model = await gateway((_body, response) => {
    calls += 1;
    if (mode === 'fail') {
      response.writeHead(401);
      response.end(JSON.stringify({ error: { message: 'auth_failed', type: 'authentication_error' } }));
      return;
    }
    // hold: leave response open until cancelled or cleanup
    heldResponses.add(response);
    response.once('close', () => heldResponses.delete(response));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-fail',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    // Provider failure -> failed
    const failAuto = await core.automations.create({
      name: 'Failing Job',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Trigger provider error',
      respectQuietHours: false,
    });
    const failedRun = await core.automations.runNow({ id: failAuto.id });
    assert.equal(failedRun.status, 'failed');
    assert.ok(failedRun.conversationId);
    assert.match(failedRun.error ?? '', /^agent_turn_/);

    // Cancelled / aborted turn -> failed
    mode = 'hold';
    const rootId = await core.root();
    const cancelAuto = await core.automations.create({
      name: 'Cancellable Job',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Hold until cancelled',
      conversationId: rootId,
      respectQuietHours: false,
    });
    const callsBefore = calls;
    const runPromise = core.automations.runNow({ id: cancelAuto.id });
    await until(() => calls > callsBefore);
    await until(async () => (await ctx.use('conversations').requestIds(rootId)).length === 1);
    const requestId = (await ctx.use('conversations').requestIds(rootId))[0]!;
    await core.conversations.cancel({ conversationId: rootId, requestId });

    const cancelledRun = await runPromise;
    assert.equal(cancelledRun.status, 'failed');
    assert.equal(cancelledRun.conversationId, rootId);
    assert.equal(cancelledRun.error, 'agent_turn_aborted');
  } finally {
    for (const res of heldResponses) res.destroy();
    await model.close();
    await core.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('code_dry_run reads stagedBranch strictly from structured task tool details and fails when none is staged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-dryrun-'));
  type Scenario =
    | 'no_tool_fake_prose'
    | 'single_structured_contradictory_prose'
    | 'batch_structured_no_prose'
    | 'staged_then_discarded'
    | 'staged_then_applied'
    | 'two_staged_second_discarded';
  let scenario: Scenario = 'no_tool_fake_prose';

  const model = await gateway((body, response) => {
    let lastUserIndex = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i]!.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    const toolResults = body.messages.slice(lastUserIndex + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (scenario === 'no_tool_fake_prose') {
      // No task tool call at all, but reply text falsely claims a staged branch.
      response.end(streamed('All done! Changes are staged on branch fake-prose-branch-999.'));
      return;
    }

    if (scenario === 'single_structured_contradictory_prose') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_single_dry',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage refactor',
              prompt: 'Refactor module',
            },
          }),
        );
        return;
      }
      // Reply prose intentionally states a DIFFERENT branch name than structured tool details.
      response.end(streamed('Completed! Changes staged on branch wrong-prose-branch.'));
      return;
    }

    if (scenario === 'batch_structured_no_prose') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_batch_dry',
            name: TASK_TOOL,
            arguments: {
              tasks: [
                {
                  kind: 'general',
                  mode: 'dry_run',
                  description: 'Batch candidate',
                  prompt: 'Try candidate fix',
                },
              ],
            },
          }),
        );
        return;
      }
      // Reply prose mentions no branch at all.
      response.end(streamed('Finished running the candidate.'));
      return;
    }

    if (scenario === 'staged_then_discarded') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_stage_1',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage temporary change',
              prompt: 'Make temp change',
            },
          }),
        );
        return;
      }
      if (toolResults.length === 1) {
        response.end(
          toolCalls({
            id: 'call_discard_1',
            name: TASK_TOOL,
            arguments: {
              action: 'discard',
              branch: 't-discarded-branch',
            },
          }),
        );
        return;
      }
      response.end(streamed('Discarded the temporary branch; staged on branch fake-after-discard.'));
      return;
    }

    if (scenario === 'staged_then_applied') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_stage_apply_1',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage change before apply',
              prompt: 'Make staged change',
            },
          }),
        );
        return;
      }
      if (toolResults.length === 1) {
        response.end(
          toolCalls({
            id: 'call_apply_1',
            name: TASK_TOOL,
            arguments: {
              action: 'apply',
              branch: 't-applied-branch',
            },
          }),
        );
        return;
      }
      response.end(streamed('Applied branch directly; staged on branch fake-after-apply.'));
      return;
    }

    if (scenario === 'two_staged_second_discarded') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_stage_a',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage surviving branch',
              prompt: 'Stage first candidate',
            },
          }),
        );
        return;
      }
      if (toolResults.length === 1) {
        response.end(
          toolCalls({
            id: 'call_stage_b',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage second branch',
              prompt: 'Stage second candidate',
            },
          }),
        );
        return;
      }
      if (toolResults.length === 2) {
        response.end(
          toolCalls({
            id: 'call_discard_b',
            name: TASK_TOOL,
            arguments: {
              action: 'discard',
              branch: 't-branch-second',
            },
          }),
        );
        return;
      }
      response.end(streamed('Kept the first staged candidate.'));
    }
  });

  type ToolDetails = NonNullable<Awaited<ReturnType<ModuleTool['execute']>>['details']>;

  // Wrap only the task tool execution so tests don't depend on macOS LayerFS native helpers,
  // while keeping the real Conversations, Automations, Pulse, and Pi Durable entry persistence.
  const stubTaskDetails = defineModule(() => ({
    name: 'stub-task-details',
    wraps: [
      {
        kind: 'tool' as const,
        tool: TASK_TOOL,
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(rawArgs) {
            const args = rawArgs as {
              action?: string;
              branch?: string;
              description?: string;
              tasks?: unknown[];
            };
            if (args.action === 'discard' && args.branch) {
              const details = TaskDetailsSchema.parse({
                action: 'discard',
                branch: args.branch,
              }) as ToolDetails;
              return { output: [{ type: 'text', text: `Discarded ${args.branch}` }], details };
            }
            if (args.action === 'apply' && args.branch) {
              const details = TaskDetailsSchema.parse({
                action: 'apply',
                branch: args.branch,
                changedFiles: ['src/applied.ts'],
              }) as ToolDetails;
              return { output: [{ type: 'text', text: `Applied ${args.branch}` }], details };
            }
            if (scenario === 'single_structured_contradictory_prose') {
              const details = TaskDetailsSchema.parse({
                conversationId: randomUUID(),
                kind: 'general',
                changedFiles: ['src/index.ts'],
                stagedBranch: 't-structured-real-42',
              }) as ToolDetails;
              return { output: [{ type: 'text', text: 'Subagent finished.' }], details };
            }
            if (scenario === 'batch_structured_no_prose') {
              const childId = randomUUID();
              const details = TaskDetailsSchema.parse({
                conversationId: childId,
                changedFiles: ['src/batch.ts'],
                tasks: [
                  {
                    conversationId: childId,
                    kind: 'general',
                    description: 'Batch candidate',
                    changedFiles: ['src/batch.ts'],
                    stagedBranch: 't-batch-structured-77',
                  },
                ],
              }) as ToolDetails;
              return { output: [{ type: 'text', text: 'Batch finished.' }], details };
            }
            if (scenario === 'staged_then_applied') {
              const details = TaskDetailsSchema.parse({
                conversationId: randomUUID(),
                kind: 'general',
                changedFiles: ['src/applied.ts'],
                stagedBranch: 't-applied-branch',
              }) as ToolDetails;
              return { output: [{ type: 'text', text: 'Staged branch.' }], details };
            }
            if (scenario === 'two_staged_second_discarded') {
              const branch =
                args.description === 'Stage surviving branch' ? 't-branch-first' : 't-branch-second';
              const details = TaskDetailsSchema.parse({
                conversationId: randomUUID(),
                kind: 'general',
                changedFiles: ['src/multi.ts'],
                stagedBranch: branch,
              }) as ToolDetails;
              return { output: [{ type: 'text', text: `Staged ${branch}.` }], details };
            }
            const details = TaskDetailsSchema.parse({
              conversationId: randomUUID(),
              kind: 'general',
              changedFiles: ['src/temp.ts'],
              stagedBranch: 't-discarded-branch',
            }) as ToolDetails;
            return { output: [{ type: 'text', text: 'Staged temp branch.' }], details };
          },
        }),
      },
    ],
  }));

  const core = await openCore(root, { env: model.env(), extra: [stubTaskDetails] });
  try {
    const rootId = await core.root();
    const dryAuto = await core.automations.create({
      name: 'Nightly Dry Run',
      mode: 'code_dry_run',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Propose cleanup changes',
      conversationId: rootId,
      respectQuietHours: false,
    });

    // 1. No task tool call / no staged branch, even though reply prose names a branch -> failed, stagedBranch null.
    scenario = 'no_tool_fake_prose';
    const noBranchRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(noBranchRun.status, 'failed');
    assert.equal(noBranchRun.stagedBranch, null);
    assert.equal(noBranchRun.error, 'dry_run_no_staged_branch');

    // 2. Structured task tool details stagedBranch wins even when reply prose names a different branch.
    scenario = 'single_structured_contradictory_prose';
    const structuredRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(structuredRun.status, 'succeeded');
    assert.equal(structuredRun.stagedBranch, 't-structured-real-42');

    // 3. Subsequent run in the SAME conversation with no staged branch does NOT reuse the previous run's branch.
    scenario = 'no_tool_fake_prose';
    const secondNoBranchRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(secondNoBranchRun.status, 'failed');
    assert.equal(secondNoBranchRun.stagedBranch, null);
    assert.equal(secondNoBranchRun.error, 'dry_run_no_staged_branch');

    // 4. Batch task tool details tasks[].stagedBranch is read even when reply prose mentions no branch.
    scenario = 'batch_structured_no_prose';
    const batchRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(batchRun.status, 'succeeded');
    assert.equal(batchRun.stagedBranch, 't-batch-structured-77');

    // 5. Branch staged and then discarded in the same run -> not succeeded, stagedBranch null.
    scenario = 'staged_then_discarded';
    const discardedRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(discardedRun.status, 'failed');
    assert.equal(discardedRun.stagedBranch, null);
    assert.equal(discardedRun.error, 'dry_run_no_staged_branch');

    // 6. Branch staged and then applied in the same run -> not succeeded, stagedBranch null.
    scenario = 'staged_then_applied';
    const appliedRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(appliedRun.status, 'failed');
    assert.equal(appliedRun.stagedBranch, null);
    assert.equal(appliedRun.error, 'dry_run_no_staged_branch');

    // 7. Two branches staged and the second discarded -> succeeds with the first surviving branch.
    scenario = 'two_staged_second_discarded';
    const survivingRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(survivingRun.status, 'succeeded');
    assert.equal(survivingRun.stagedBranch, 't-branch-first');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('automation targeting a legacy pulse conversation fails cleanly without appending to pulse', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-legacy-pulse-'));
  let modelCalls = 0;
  const model = await gateway((_body, response) => {
    modelCalls += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('Should not run on pulse'));
  });

  let ctx!: ModuleContext;
  const core = await openCore(root, {
    env: model.env(),
    extra: [
      defineModule(c => ({
        name: 'probe-auto-legacy-pulse',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    const legacyPulseId = randomUUID();
    await ctx.use('conversations').exploration({
      conversationId: legacyPulseId,
      cwd: root,
      title: 'Legacy Pulse Job',
    });

    const auto = await core.automations.create({
      name: 'Legacy Pulse Target',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Do not run in pulse',
      conversationId: legacyPulseId,
      respectQuietHours: false,
    });
    const run = await core.automations.runNow({ id: auto.id });
    assert.equal(run.status, 'failed');
    assert.equal(run.error, 'invalid_automation_conversation');
    assert.equal(modelCalls, 0);
    assert.deepEqual(await ctx.use('conversations').requestIds(legacyPulseId), []);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('code_dry_run preserves stagedBranch when a turn fails due to length truncation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-auto-dryrun-trunc-'));
  type Scenario =
    | 'staged_then_text_truncated'
    | 'staged_then_tool_call_truncated'
    | 'staged_discarded_then_text_truncated'
    | 'no_stage_text_truncated'
    | 'non_dry_run_staged_then_text_truncated'
    | 'pre_tool_narration_then_truncated';
  let scenario: Scenario = 'staged_then_text_truncated';

  const model = await gateway((body, response) => {
    let lastUserIndex = -1;
    for (let i = body.messages.length - 1; i >= 0; i--) {
      if (body.messages[i]!.role === 'user') {
        lastUserIndex = i;
        break;
      }
    }
    const toolResults = body.messages.slice(lastUserIndex + 1).filter(m => m.role === 'tool');
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (scenario === 'no_stage_text_truncated') {
      response.end(lengthText('Partial report before any branch was staged...'));
      return;
    }

    if (scenario === 'pre_tool_narration_then_truncated') {
      if (toolResults.length === 0) {
        // Pre-tool narration followed by a tool call, then the subsequent generation truncates.
        const chunk1 = `data: ${JSON.stringify({
          id: 'chatcmpl-pre',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'test-model',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'INTERNAL_PRE_TOOL_NARRATION_MUST_NOT_LEAK' }, finish_reason: null }],
        })}\n\n`;
        const chunk2 = `data: ${JSON.stringify({
          id: 'chatcmpl-pre',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'test-model',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_pre_narration_fail',
                    type: 'function',
                    function: {
                      name: TASK_TOOL,
                      arguments: JSON.stringify({
                        kind: 'general',
                        mode: 'dry_run',
                        description: 'Stage after pre-tool narration',
                        prompt: 'Stage changes',
                      }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        })}\n\n`;
        const chunk3 = `data: ${JSON.stringify({
          id: 'chatcmpl-pre',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'test-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        })}\n\ndata: [DONE]\n\n`;
        response.end(chunk1 + chunk2 + chunk3);
        return;
      }
      response.end(lengthText('TRUNCATED_PARTIAL_TAIL_MUST_NOT_LEAK'));
      return;
    }

    if (scenario === 'staged_then_text_truncated' || scenario === 'non_dry_run_staged_then_text_truncated') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_trunc_stage_text',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage candidate before text truncation',
              prompt: 'Prepare staged changes',
            },
          }),
        );
        return;
      }
      response.end(lengthText('Partial dry-run report cut off by token limit.'));
      return;
    }

    if (scenario === 'staged_then_tool_call_truncated') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_trunc_stage_tool',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage candidate before tool truncation',
              prompt: 'Prepare staged changes',
            },
          }),
        );
        return;
      }
      response.end(
        lengthToolCall(
          {
            id: 'call_cut_mid_args',
            name: TASK_TOOL,
            rawArguments: '{"kind":"general","prompt":"truncated',
          },
          'Checking one more detail before finishing...',
        ),
      );
      return;
    }

    if (scenario === 'staged_discarded_then_text_truncated') {
      if (toolResults.length === 0) {
        response.end(
          toolCalls({
            id: 'call_trunc_stage_discard',
            name: TASK_TOOL,
            arguments: {
              kind: 'general',
              mode: 'dry_run',
              description: 'Stage then discard before truncation',
              prompt: 'Try candidate',
            },
          }),
        );
        return;
      }
      if (toolResults.length === 1) {
        response.end(
          toolCalls({
            id: 'call_trunc_discard',
            name: TASK_TOOL,
            arguments: {
              action: 'discard',
              branch: 't-truncated-discarded-3',
            },
          }),
        );
        return;
      }
      response.end(lengthText('Discarded branch; starting explanation...'));
    }
  });

  type ToolDetails = NonNullable<Awaited<ReturnType<ModuleTool['execute']>>['details']>;

  const stubTaskDetails = defineModule(() => ({
    name: 'stub-task-details-trunc',
    wraps: [
      {
        kind: 'tool' as const,
        tool: TASK_TOOL,
        wrap: (tool: ModuleTool): ModuleTool => ({
          ...tool,
          async execute(rawArgs) {
            const args = rawArgs as { action?: string; branch?: string };
            if (args.action === 'discard' && args.branch) {
              const details = TaskDetailsSchema.parse({
                action: 'discard',
                branch: args.branch,
              }) as ToolDetails;
              return { output: [{ type: 'text', text: `Discarded ${args.branch}` }], details };
            }
            const branch =
              scenario === 'staged_then_tool_call_truncated'
                ? 't-truncated-staged-2'
                : scenario === 'staged_discarded_then_text_truncated'
                  ? 't-truncated-discarded-3'
                  : 't-truncated-staged-1';
            const details = TaskDetailsSchema.parse({
              conversationId: randomUUID(),
              kind: 'general',
              changedFiles: ['src/candidate.ts'],
              stagedBranch: branch,
            }) as ToolDetails;
            return { output: [{ type: 'text', text: `Staged ${branch}.` }], details };
          },
        }),
      },
    ],
  }));

  const core = await openCore(root, { env: model.env(), extra: [stubTaskDetails] });
  try {
    const dryAuto = await core.automations.create({
      name: 'Truncated Dry Run',
      mode: 'code_dry_run',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Propose a staged change',
      respectQuietHours: false,
    });

    // 1. Staged branch then final text reply truncated -> failed, preserves stagedBranch, no partial reply delivered.
    scenario = 'staged_then_text_truncated';
    const textTruncRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(textTruncRun.status, 'failed');
    assert.equal(textTruncRun.error, 'agent_turn_truncated_text');
    assert.equal(textTruncRun.stagedBranch, 't-truncated-staged-1');
    assert.equal(textTruncRun.summary, null);
    assert.equal(textTruncRun.stdout, null);

    // 2. Staged branch then incomplete tool call truncated -> failed, preserves stagedBranch, no partial reply delivered.
    scenario = 'staged_then_tool_call_truncated';
    const toolTruncRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(toolTruncRun.status, 'failed');
    assert.equal(toolTruncRun.error, 'agent_turn_truncated_tool_call');
    assert.equal(toolTruncRun.stagedBranch, 't-truncated-staged-2');
    assert.equal(toolTruncRun.summary, null);
    assert.equal(toolTruncRun.stdout, null);

    // 3. Staged branch discarded earlier in the turn then truncated -> failed, stagedBranch null.
    scenario = 'staged_discarded_then_text_truncated';
    const discardedTruncRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(discardedTruncRun.status, 'failed');
    assert.equal(discardedTruncRun.error, 'agent_turn_truncated_text');
    assert.equal(discardedTruncRun.stagedBranch, null);

    // 4. Control: truncated dry run with nothing staged -> failed, stagedBranch null.
    scenario = 'no_stage_text_truncated';
    const noStageTruncRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(noStageTruncRun.status, 'failed');
    assert.equal(noStageTruncRun.error, 'agent_turn_truncated_text');
    assert.equal(noStageTruncRun.stagedBranch, null);

    // 5. Control: non-dry-run automation keeps stagedBranch null even if task returned stagedBranch.
    const regularAuto = await core.automations.create({
      name: 'Truncated Regular Agent',
      mode: 'agent',
      scheduleKind: 'interval',
      intervalMinutes: 60,
      prompt: 'Run regular agent turn',
      respectQuietHours: false,
    });
    scenario = 'non_dry_run_staged_then_text_truncated';
    const regularTruncRun = await core.automations.runNow({ id: regularAuto.id });
    assert.equal(regularTruncRun.status, 'failed');
    assert.equal(regularTruncRun.error, 'agent_turn_truncated_text');
    assert.equal(regularTruncRun.stagedBranch, null);
    assert.equal(regularTruncRun.summary, null);
    assert.equal(regularTruncRun.stdout, null);

    // 6. Pre-tool narration followed by truncated failure -> neither narration nor partial text leaks to summary/stdout/runCompleted.
    scenario = 'pre_tool_narration_then_truncated';
    const narrationFailRun = await core.automations.runNow({ id: dryAuto.id });
    assert.equal(narrationFailRun.status, 'failed');
    assert.equal(narrationFailRun.error, 'agent_turn_truncated_text');
    assert.equal(narrationFailRun.stagedBranch, 't-truncated-staged-1');
    assert.equal(narrationFailRun.summary, null);
    assert.equal(narrationFailRun.stdout, null);
    const narrationEvent = core.events.find(
      ev =>
        ev.module === 'automations' &&
        ev.event === 'runCompleted' &&
        (ev.payload as { id?: string }).id === narrationFailRun.id,
    );
    assert.ok(narrationEvent);
    const narrationPayload = narrationEvent.payload as { summary: string | null; stdout: string | null; stagedBranch: string | null };
    assert.equal(narrationPayload.summary, null);
    assert.equal(narrationPayload.stdout, null);
    assert.equal(narrationPayload.stagedBranch, 't-truncated-staged-1');

    // Verify persisted runs also retain stagedBranch on the failed dry-run records.
    const persistedRuns = (await core.automations.runs({ automationId: dryAuto.id })).runs;
    const persistedText = persistedRuns.find(r => r.id === textTruncRun.id);
    const persistedTool = persistedRuns.find(r => r.id === toolTruncRun.id);
    assert.equal(persistedText?.stagedBranch, 't-truncated-staged-1');
    assert.equal(persistedTool?.stagedBranch, 't-truncated-staged-2');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
