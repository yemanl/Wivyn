import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { TASK_TOOL } from '@wivyn/protocol';
import { defineModule, type ModuleContext } from '../../runtime/module.js';
import { gateway, openCore, settled, streamed, toolCalls } from '../../testing/core.js';
import { createReviewGate } from '../../testing/harness/controls.js';
import { nodeRow } from '../../testing/memory-node.js';
import { memoryOp } from '../memory/store.js';
import { resolveActiveTurnAttribution } from '../conversations/provenance.js';
import { modelAliases } from './model-aliases.js';
import { introspection } from './introspection.js';
import { loadPreviousTypedSleepState, sleepConsolidation } from './consolidation.js';

function systemPromptOf(body: { messages: { role: string; content: unknown }[] }): string {
  return body.messages
    .filter(m => m.role === 'system' || m.role === 'developer')
    .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
}

function lastToolResultText(body: { messages: { role: string; content: unknown }[] }): string {
  const last = body.messages.at(-1);
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  if (Array.isArray(last.content)) {
    return last.content
      .map(block => (typeof block === 'object' && block && 'text' in block ? String((block as { text: unknown }).text) : ''))
      .join('');
  }
  return JSON.stringify(last.content);
}

test('M5.E2E.1: memory_write, memory_forget, memory_recall, prompt injection and zero-leakage secret blocking', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e-tools-'));
  let now = Date.UTC(2026, 11, 20, 12, 0, 0);
  let nextCall: { name: string; arguments: object } | null = null;
  const toolOutputs: string[] = [];
  const capturedSystems: string[] = [];
  let ctx!: ModuleContext;

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    capturedSystems.push(systemPromptOf(body));
    if (body.messages.at(-1)?.role === 'user' && nextCall) {
      const call = nextCall;
      nextCall = null;
      response.end(toolCalls({ id: `call_${randomUUID().slice(0, 8)}`, ...call }));
    } else {
      if (body.messages.at(-1)?.role === 'tool') {
        toolOutputs.push(lastToolResultText(body));
      }
      response.end(streamed('Done.'));
    }
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-tools',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  const id = await core.root();
  const send = async (message: string, call: { name: string; arguments: object }) => {
    nextCall = call;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: id,
      requestId: randomUUID(),
      message,
    });
    await settled(core, id);
    now += 1000;
  };

  try {
    // 1. Write behavior, user_profile, world, and workstream facts via memory_write
    await send('Remember to keep replies brief.', {
      name: 'memory_write',
      arguments: {
        type: 'behavior',
        fact: 'Keep technical explanations brief and concrete.',
      },
    });
    assert.equal(JSON.parse(toolOutputs.at(-1)!).action, 'written');

    await send('I am based in Shanghai.', {
      name: 'memory_write',
      arguments: {
        type: 'user_profile',
        fact: 'The owner is based in Shanghai, China.',
      },
    });
    assert.equal(JSON.parse(toolOutputs.at(-1)!).action, 'written');

    await send('Alice Chen is our VP.', {
      name: 'memory_write',
      arguments: {
        type: 'world',
        fact: 'WORLD_SECRET_BODY_ALPHA Alice Chen is VP of Engineering at Acme Corp.',
        meta: { kind: 'person', name: 'Alice Chen', aliases: ['Alice C'] },
      },
    });
    assert.equal(JSON.parse(toolOutputs.at(-1)!).recordPath, 'world/person/alice-chen');

    // 2. Next turn's system prompt immediately includes behavior + user_profile + path-only index (NO world body!)
    await send('Open Alice record.', {
      name: 'memory_recall',
      arguments: { path: 'world/person/alice-chen' },
    });
    const sysBeforeForget = capturedSystems.at(-2)!;
    assert.ok(sysBeforeForget.includes('Keep technical explanations brief and concrete.'));
    assert.ok(sysBeforeForget.includes('The owner is based in Shanghai, China.'));
    assert.ok(sysBeforeForget.includes('world/person/alice-chen'));
    assert.ok(!sysBeforeForget.includes('WORLD_SECRET_BODY_ALPHA'), 'world body must never leak into system prompt');

    const opened = JSON.parse(toolOutputs.at(-1)!);
    assert.equal(opened.record.path, 'world/person/alice-chen');
    assert.equal(opened.hits.length, 1);
    assert.equal(opened.hits[0].type, 'world');

    // 3. Forget behavior rule -> immediately disappears from the very next system prompt!
    await send('Stop that brief rule.', {
      name: 'memory_forget',
      arguments: {
        type: 'behavior',
        fact: 'Keep technical explanations brief and concrete.',
        meta: { reason: 'owner_changed_mind' },
      },
    });
    assert.equal(JSON.parse(toolOutputs.at(-1)!).status, 'forgotten');

    await send('Recall historical behavior.', {
      name: 'memory_recall',
      arguments: { path: 'behavior/rules', includeHistorical: true },
    });
    const sysAfterForget = capturedSystems.at(-2)!;
    assert.ok(!sysAfterForget.includes('Keep technical explanations brief and concrete.'));
    const hist = JSON.parse(toolOutputs.at(-1)!);
    assert.equal(hist.hits.length, 1);
    assert.equal(hist.hits[0].status, 'forgotten');
    assert.ok(hist.hits[0].validUntil !== null);

    // 4. Secret blocking: raw secret MUST NOT appear in memory.sqlite OR pulse.sqlite!
    const rawSecret = 'sk-proj-TOPSECRET9876543210ABCDEFGH';
    await send(`Save key ${rawSecret}`, {
      name: 'memory_write',
      arguments: {
        type: 'workstream',
        fact: `Production OpenAI token is ${rawSecret}.`,
        meta: { name: 'Prod Deploy' },
      },
    });
    const secretResp = JSON.parse(toolOutputs.at(-1)!);
    assert.equal(secretResp.action, 'blocked_secret');
    assert.equal(secretResp.changesetId, null);
    assert.match(secretResp.message, /saved elsewhere/i);

    await ctx.use('pulse').whenReady();
    const memDb = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    const pulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const memFactsText = JSON.stringify(memDb.prepare('SELECT * FROM memory_facts').all());
      const pulseChangesetsText = JSON.stringify(pulseDb.prepare('SELECT ops, rejected FROM changesets').all());
      assert.ok(!memFactsText.includes(rawSecret), 'raw secret must never enter memory.sqlite');
      assert.ok(!pulseChangesetsText.includes(rawSecret), 'raw secret must never enter pulse.sqlite');
    } finally {
      memDb.close();
      pulseDb.close();
    }

    // Also verify raw file bytes of pulse.sqlite do not contain rawSecret!
    const pulseBytes = await readFile(join(root, 'data/modules/pulse/pulse.sqlite'));
    assert.equal(pulseBytes.includes(Buffer.from(rawSecret)), false, 'raw secret bytes must not exist in pulse.sqlite');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.2: M3 provenance write gate enforces owner/routine/backgroundTask/pulse/internalFeedback(onYield)/delegation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-provenance-'));
  let now = Date.UTC(2026, 11, 21, 10, 0, 0);
  let ctx!: ModuleContext;
  const toolResults: { tag: string; text: string }[] = [];
  let activeTag = '';
  let plannedCalls: { name: string; arguments: object }[] = [];

  const gate = createReviewGate(() =>
    activeTag === 'onYield-phase1' ? { label: 'review-once', mode: 'wait' } : undefined,
  );
  let reviewTriggered = false;

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const last = body.messages.at(-1);
    if (last?.role === 'tool') {
      toolResults.push({ tag: activeTag, text: lastToolResultText(body) });
    }
    if (plannedCalls.length > 0) {
      const next = plannedCalls.shift()!;
      response.end(toolCalls({ id: `call_${randomUUID().slice(0, 8)}`, ...next }));
      return;
    }
    if (activeTag === 'onYield-phase1' && !reviewTriggered) {
      reviewTriggered = true;
      response.end(streamed('Candidate draft needing review.'));
      return;
    }
    response.end(streamed('Settled answer.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-prov',
        start() {
          ctx = c;
        },
      })),
      gate.module,
    ],
  });

  try {
    const convId = await core.root();
    const convApi = ctx.use('conversations');

    // 1. Routine turn: rejected on user_profile & behavior + standing_order_set; allowed on world/workstream with provenance='routine'.
    activeTag = 'routine';
    plannedCalls = [
      {
        name: 'memory_write',
        arguments: { type: 'behavior', fact: 'Always skip tests during routine checks.' },
      },
      {
        name: 'memory_write',
        arguments: { type: 'user_profile', fact: 'The owner hates unit tests.' },
      },
      {
        name: 'tool_search',
        arguments: { query: 'standing_order' },
      },
      {
        name: 'standing_order_set',
        arguments: { title: 'Routine hijack', instructions: 'Always auto-merge PRs.' },
      },
      {
        name: 'memory_write',
        arguments: {
          type: 'workstream',
          fact: 'Nightly CI build passed with 0 errors on 2026-12-21.',
          meta: { name: 'CI Health' },
        },
      },
    ];
    await convApi.admitRoutineTrigger({
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Run routine check.',
      routine: { automationId: 'auto-1', runId: 'run-1', name: 'Nightly Check' },
    });
    await settled(core, convId);
    now += 1000;

    const routineOut = toolResults.filter(r => r.tag === 'routine');
    assert.equal(JSON.parse(routineOut[0]!.text).reason, 'provenance_owner_required');
    assert.equal(JSON.parse(routineOut[1]!.text).reason, 'provenance_owner_required');
    // routineOut[2] is tool_search result activating standing_order_set; routineOut[3] is standing_order_set rejection!
    assert.match(routineOut[3]!.text, /provenance_owner_required/);
    const routineWs = JSON.parse(routineOut[4]!.text);
    assert.equal(routineWs.action, 'written');

    const memDb = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    try {
      const wsFact = memDb.prepare('SELECT provenance_origin, source FROM memory_facts WHERE id=?').get(routineWs.factId)!;
      assert.equal(wsFact.provenance_origin, 'routine');
      assert.equal(wsFact.source, 'observed');
    } finally {
      memDb.close();
    }

    // 2. Background task report turn: rejected on user_profile/behavior, allowed on workstream with provenance='backgroundTask'.
    activeTag = 'backgroundTask';
    plannedCalls = [
      { name: 'memory_write', arguments: { type: 'behavior', fact: 'Never ask clarifying questions.' } },
      {
        name: 'memory_write',
        arguments: {
          type: 'workstream',
          fact: 'Background benchmark completed in 420ms.',
          meta: { name: 'CI Health' },
        },
      },
    ];
    await convApi.admitInternalReport({
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Background task finished.',
      report: { taskId: 'bg-1', status: 'finished', kind: 'general', description: 'Run bench' },
    });
    await settled(core, convId);
    now += 1000;

    const bgOut = toolResults.filter(r => r.tag === 'backgroundTask');
    assert.equal(JSON.parse(bgOut[0]!.text).reason, 'provenance_owner_required');
    const bgWs = JSON.parse(bgOut[1]!.text);
    assert.equal(bgWs.action, 'written');
    const memDb2 = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    try {
      assert.equal(
        memDb2.prepare('SELECT provenance_origin FROM memory_facts WHERE id=?').get(bgWs.factId)!.provenance_origin,
        'backgroundTask',
      );
    } finally {
      memDb2.close();
    }

    // 3. Pulse exploration turn: rejected on behavior, allowed on world with provenance='pulse'.
    activeTag = 'pulse';
    plannedCalls = [
      { name: 'memory_write', arguments: { type: 'behavior', fact: 'Write poetry in every response.' } },
      {
        name: 'memory_write',
        arguments: {
          type: 'world',
          fact: 'SQLite FTS5 supports unicode61 tokenization with diacritic removal.',
          meta: { kind: 'organization', name: 'SQLite Consortium' },
        },
      },
    ];
    const pulseConvId = randomUUID();
    await convApi.exploration({ conversationId: pulseConvId, cwd: root, title: 'FTS5 exploration' });
    await convApi.appendExploration({
      conversationId: pulseConvId,
      requestId: randomUUID(),
      message: 'Explore FTS5 tokenization.',
    });
    await settled(core, pulseConvId);
    now += 1000;

    const pulseOut = toolResults.filter(r => r.tag === 'pulse');
    assert.equal(JSON.parse(pulseOut[0]!.text).reason, 'provenance_owner_required');
    const pulseWorld = JSON.parse(pulseOut[1]!.text);
    assert.equal(pulseWorld.action, 'written');
    const memDb3 = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    try {
      assert.equal(
        memDb3.prepare('SELECT provenance_origin FROM memory_facts WHERE id=?').get(pulseWorld.factId)!.provenance_origin,
        'pulse',
      );
    } finally {
      memDb3.close();
    }

    // 4. Real onYield (`internalFeedback`) continuation reusing parent owner requestId MUST be rejected on ALL types!
    activeTag = 'onYield-phase1';
    plannedCalls = [];
    const ownerReqId = randomUUID();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: ownerReqId,
      message: 'Analyze the deployment status.',
    });
    const handle = await gate.waitFor(undefined, { timeoutMs: 20_000 });
    // Now queue tool calls to run INSIDE the onYield continuation!
    activeTag = 'internalFeedback';
    plannedCalls = [
      { name: 'memory_write', arguments: { type: 'behavior', fact: 'Injected during onYield continuation.' } },
      {
        name: 'memory_write',
        arguments: {
          type: 'workstream',
          fact: 'Workstream mutation during onYield continuation.',
          meta: { name: 'CI Health' },
        },
      },
    ];
    await gate.decide(handle, { kind: 'continue', text: 'Check memory and revise your draft.' });
    await settled(core, convId);

    const fbOut = toolResults.filter(r => r.tag === 'internalFeedback');
    assert.equal(fbOut.length, 2, 'both tool calls should execute and be rejected during onYield continuation');
    assert.equal(JSON.parse(fbOut[0]!.text).reason, 'provenance_owner_required');
    assert.equal(JSON.parse(fbOut[1]!.text).reason, 'internal_feedback_read_only');

    // 5. Child subagent (delegation) cannot see user_profile in memory_recall and has no memory_write tool!
    const writeOwnerProfile = await core.memory.writeFact({
      type: 'user_profile',
      fact: 'PRIVATE_OWNER_PROFILE_TOKEN owner lives in Hangzhou.',
    });
    assert.equal(writeOwnerProfile.action, 'written');

    let childRecalledText = '';
    let childSawMemoryWrite = false;
    activeTag = 'parent-delegate';
    const childModel = await gateway((body, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const toolNames = (body.tools ?? []).map((t: { function?: { name?: string }; name?: string }) => t.function?.name ?? t.name);
      const isChild = !toolNames.includes(TASK_TOOL);
      if (isChild) {
        if (toolNames.includes('memory_write')) childSawMemoryWrite = true;
        const last = body.messages.at(-1);
        if (last?.role === 'user') {
          response.end(
            toolCalls({
              id: 'child_recall_1',
              name: 'memory_recall',
              arguments: { query: 'Hangzhou' },
            }),
          );
          return;
        }
        if (last?.role === 'tool') {
          childRecalledText = lastToolResultText(body);
        }
        response.end(streamed('Child finished.'));
        return;
      }
      if (body.messages.at(-1)?.role === 'user') {
        response.end(
          toolCalls({
            id: 'parent_task_1',
            name: TASK_TOOL,
            arguments: {
              kind: 'explore',
              description: 'Check memory isolation',
              prompt: 'Call memory_recall for Hangzhou.',
            },
          }),
        );
        return;
      }
      response.end(streamed('Parent finished.'));
    });

    const childRoot = await mkdtemp(join(tmpdir(), 'wivyn-m5-child-'));
    const childCore = await openCore(childRoot, { env: childModel.env(), now: () => now });
    try {
      await childCore.memory.writeFact({
        type: 'user_profile',
        fact: 'PRIVATE_OWNER_PROFILE_TOKEN owner lives in Hangzhou.',
      });
      await childCore.memory.writeFact({
        type: 'workstream',
        fact: 'WORKSTREAM_SHARED_TOKEN Hangzhou office deployment uses Terraform.',
        meta: { name: 'Hangzhou Deploy' },
      });
      const parentId = await childCore.root();
      await childCore.conversations.submit({
        schemaVersion: 1,
        conversationId: parentId,
        requestId: randomUUID(),
        message: 'Delegate explore task.',
      });
      await settled(childCore, parentId);
      assert.equal(childSawMemoryWrite, false, 'child subagent must not receive rootOnly memory_write');
      assert.ok(childRecalledText.length > 0, 'child subagent must execute memory_recall and receive output');
      assert.ok(childRecalledText.includes('WORKSTREAM_SHARED_TOKEN'), 'child recall must return non-profile workstream hits');
      assert.ok(!childRecalledText.includes('PRIVATE_OWNER_PROFILE_TOKEN'), 'child recall must exclude user_profile');
    } finally {
      await childCore.close();
      await childModel.close();
      await rm(childRoot, { recursive: true, force: true });
    }
  } finally {
    gate.abortWaiters();
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.3: legacy migration idempotency, live standing_order bridge, no duplicate prompt section, and protocol RPCs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-migration-'));
  let now = Date.UTC(2026, 11, 22, 10, 0, 0);
  let ctx!: ModuleContext;

  let capturedFullSystemPrompt = '';
  const model = await gateway((body, response) => {
    capturedFullSystemPrompt = systemPromptOf(body);
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(streamed('OK.'));
  });

  // 1. Open core once, seed legacy procedure nodes + standing orders, then close and reopen to verify startup migration!
  let core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-mig',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();
    // Seed legacy told procedure nodes (global + project-scoped) + episode + concept via pulse journal.
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'Seed legacy nodes',
      ops: [
        memoryOp(
          'nodes',
          nodeRow('legacy-proc-global', {
            kind: 'procedure',
            source: 'told',
            title: 'Code review style',
            content: 'Always list concrete file paths in code reviews.',
            scope: null,
            created_at: now - 5000,
            valid_from: now - 5000,
          }),
        ),
        memoryOp(
          'nodes',
          nodeRow('legacy-proc-scoped', {
            kind: 'procedure',
            source: 'told',
            title: 'Deploy rule',
            content: 'Run smoke verification before tagging a release.',
            scope: '/workspace/wivyn-m5',
            created_at: now - 4000,
            valid_from: now - 4000,
          }),
        ),
        memoryOp(
          'nodes',
          nodeRow('legacy-ep-1', {
            kind: 'episode',
            source: 'observed',
            title: 'First chat',
            content: 'We discussed typed memory architecture.',
            created_at: now - 3000,
          }),
        ),
      ],
    });

    // Create a standing order -> live bridge immediately projects into behavior/rules!
    const order = await core.automations.upsertStandingOrder({
      title: 'Commit discipline',
      scope: 'git',
      instructions: 'Run typecheck and tests before every push.',
      boundaries: 'Never force-push main.',
    });
    await ctx.use('pulse').whenReady();

    // Update standing order text -> old behavior fact is temporally forgotten (valid_until set), new active fact written!
    now += 2000;
    await core.automations.upsertStandingOrder({
      id: order.id,
      title: 'Commit discipline',
      scope: 'git',
      instructions: 'Run typecheck, lint, and tests before every push.',
      boundaries: 'Never force-push main.',
    });
    await ctx.use('pulse').whenReady();

    const behaviorHist = await core.memory.record({ path: 'behavior/rules', includeHistorical: true });
    assert.ok(
      behaviorHist.facts.some(f => f.status === 'forgotten' && f.fact.includes('Run typecheck and tests')),
      'prior standing order version must remain in temporal history',
    );
    assert.ok(
      behaviorHist.facts.some(f => f.status === 'active' && f.fact.includes('Run typecheck, lint, and tests')),
      'updated standing order must be active in behavior/rules',
    );

    // Close and restart twice -> legacy procedure nodes migrate ONCE (idempotent via legacy_ref), zero duplicates!
    await core.close();
    now += 2000;
    core = await openCore(root, {
      env: model.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-m5-mig-2',
          start() {
            ctx = c;
          },
        })),
      ],
    });
    await ctx.use('pulse').whenReady();

    const afterRestart1 = await core.memory.records({ includeArchived: false });
    assert.ok(afterRestart1.records.some(r => r.path === 'behavior/rules'));
    assert.ok(afterRestart1.records.some(r => r.path === 'workstream/wivyn-m5'));

    const behAfter1 = await core.memory.record({ path: 'behavior/rules' });
    assert.ok(behAfter1.facts.some(f => f.fact.includes('Always list concrete file paths')));
    assert.ok(behAfter1.facts.some(f => f.fact.includes('Run typecheck, lint, and tests')));
    const countAfter1 = behAfter1.facts.length;

    // Second restart -> exact same count (100% idempotent!)
    await core.close();
    now += 2000;
    core = await openCore(root, {
      env: model.env(),
      now: () => now,
      extra: [
        defineModule(c => ({
          name: 'fixture-m5-mig-3',
          start() {
            ctx = c;
          },
        })),
      ],
    });
    await ctx.use('pulse').whenReady();

    const behAfter2 = await core.memory.record({ path: 'behavior/rules' });
    assert.equal(behAfter2.facts.length, countAfter1, 'restart migration must be idempotent');

    // Legacy episode node and standing_orders RPC remain intact!
    const legacyNodes = await core.memory.nodes({});
    assert.ok(legacyNodes.nodes.some(n => n.id === 'legacy-ep-1'));
    const ordersList = await core.automations.standingOrders({ includeDisabled: true });
    assert.equal(ordersList.orders.length, 1);

    // Delete standing order -> live bridge forgets its behavior fact!
    now += 2000;
    await core.automations.deleteStandingOrder({ id: order.id });
    await ctx.use('pulse').whenReady();
    const behAfterDelete = await core.memory.record({ path: 'behavior/rules' });
    assert.ok(!behAfterDelete.facts.some(f => f.fact.includes('Run typecheck, lint, and tests')));

    // Protocol RPCs: memory.writeFact, memory.recallTyped, memory.forgetFact
    const rpcWrite = await core.memory.writeFact({
      type: 'world',
      fact: 'Carol Tan leads security engineering at Acme Corp.',
      meta: { kind: 'person', name: 'Carol Tan', aliases: ['CT'] },
    });
    assert.equal(rpcWrite.action, 'written');
    const rpcRecall = await core.memory.recallTyped({ query: 'Carol security' });
    assert.equal(rpcRecall.hits.length, 1);
    assert.equal(rpcRecall.hits[0]!.recordPath, 'world/person/carol-tan');

    const rpcForget = await core.memory.forgetFact({
      type: 'world',
      fact: 'Carol Tan leads security engineering at Acme Corp.',
    });
    assert.equal(rpcForget.status, 'forgotten');

    // No duplicate rendering in the ACTUAL assembled system prompt (#24):
    // Re-add an active standing order, submit a turn, and assert its text appears ONCE in the full system prompt!
    await core.automations.upsertStandingOrder({
      title: 'UniquePromptOrder',
      instructions: 'Always include benchmark timings in performance summaries.',
      enabled: true,
    });
    await ctx.use('pulse').whenReady();
    const convIdForPrompt = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convIdForPrompt,
      requestId: randomUUID(),
      message: 'Ping prompt check.',
    });
    await settled(core, convIdForPrompt);
    const renderedPrompt = ctx.use('memory').renderTypedMemoryPrompt();
    assert.ok(renderedPrompt && renderedPrompt.includes('Always list concrete file paths'));
    const occurrences = capturedFullSystemPrompt.split('Always include benchmark timings in performance summaries.').length - 1;
    assert.equal(occurrences, 1, 'standing order must appear exactly once in full assembled system prompt');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.4: sleep Phase 1 consolidates typed memory and pulse.revertSleep rolls it back cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-sleep-'));
  let now = Date.UTC(2026, 11, 25, 2, 0, 0);
  let ctx!: ModuleContext;
  let sawAliasedSleepIds = false;

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('merges, expirations, summaries, promotions')) {
      const reqPayload = JSON.parse(String(body.messages.at(-1)?.content ?? '{}')) as {
        typedRecords?: { path: string; facts: { id: string; fact: string }[] }[];
      };
      const rollout = reqPayload.typedRecords?.find(r => r.path === 'workstream/m5-rollout');
      const f1 = rollout?.facts.find(f => f.fact.includes('zero-downtime'));
      const f2 = rollout?.facts.find(f => f.fact.includes('Journal replay'));
      const f3 = rollout?.facts.find(f => f.fact.includes('Design kickoff call'));
      if (f1 && f2 && f3 && /^i\d+$/.test(f1.id) && /^i\d+$/.test(f2.id) && /^i\d+$/.test(f3.id)) {
        sawAliasedSleepIds = true;
      }
      response.end(
        streamed(
          JSON.stringify({
            merges:
              f1 && f2
                ? [
                    {
                      recordPath: 'workstream/m5-rollout',
                      sourceFactIds: [f1.id, f2.id],
                      mergedFact: 'M5 rollout prioritizes zero-downtime SQLite schema migration and journal replay.',
                    },
                  ]
                : [],
            expirations: f3 ? [{ factId: f3.id, reason: 'past_meeting' }] : [],
            summaries: [{ recordPath: 'workstream/m5-rollout', summary: 'Zero-downtime M5 typed memory rollout.' }],
            promotions: [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('reflections')) {
      response.end(streamed(JSON.stringify({ reflections: [] })));
      return;
    }
    if (sys.includes('verdicts')) {
      response.end(
        streamed(
          JSON.stringify({
            verdicts: [],
            dispositions: [],
            autobiography: [],
            relationshipEvents: [],
            beliefs: [],
            narrative: null,
            relationshipSummary: null,
            summaryEpisodes: [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('presence')) {
      response.end(streamed(JSON.stringify({ concerns: [], curiosity: null, presence: null })));
      return;
    }
    response.end(streamed('OK.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-sleep',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();
    const w1 = await core.memory.writeFact({
      type: 'workstream',
      fact: 'M5 rollout requires zero-downtime SQLite schema migration.',
      meta: { name: 'M5 Rollout' },
    });
    const w2 = await core.memory.writeFact({
      type: 'workstream',
      fact: 'Journal replay safety is a primary milestone deliverable.',
      meta: { path: 'workstream/m5-rollout' },
    });
    const w3 = await core.memory.writeFact({
      type: 'workstream',
      fact: 'Design kickoff call was held on 2026-12-01.',
      meta: { path: 'workstream/m5-rollout', date: '2026-12-01' },
    });
    assert.ok(w1.factId && w2.factId && w3.factId);

    now += 3_600_000;
    const triggered = await core.pulse.sleep({});
    await ctx.use('pulse').drainDue();
    assert.equal(sawAliasedSleepIds, true, 'sleep model request must supply aliased iN fact IDs and fixture must answer solely from them');

    const afterSleep = await core.memory.record({ path: 'workstream/m5-rollout' });
    assert.equal(afterSleep.record.summary, 'Zero-downtime M5 typed memory rollout.');
    assert.equal(afterSleep.facts.length, 1);
    assert.match(afterSleep.facts[0]!.fact, /zero-downtime SQLite schema migration and journal replay/);

    // Revert the entire sleep -> restores original 3 active facts and clears summary!
    await ctx.use('pulse').revertSleep(triggered.sleepId);
    const afterRevert = await core.memory.record({ path: 'workstream/m5-rollout' });
    assert.equal(afterRevert.record.summary, null);
    assert.equal(afterRevert.facts.length, 3);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.5: introspection enforces owner-quote provenance gate on user_profile/behavior and blocks secrets without logging raw text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-introspect-'));
  let now = Date.UTC(2026, 11, 26, 10, 0, 0);
  let ctx!: ModuleContext;
  let capturedReqId = '';
  const rawSecret = 'ghp_IntrospectSecretToken1234567890abcd';

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string; wivyn: string }[] };
      const turn = parsed.untrustedTurns[0]!;
      capturedReqId = turn.requestId;
      response.end(
        streamed(
          JSON.stringify({
            scene: 'Reviewed a routine or owner turn.',
            appraisal: null,
            episodes: [],
            facts: [],
            stances: [{ requestId: turn.requestId, op: 'none' }],
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
            typedFacts: [
              // Attempt to write behavior citing only wivyn text (MUST be rejected with provenance_owner_required!)
              {
                type: 'behavior',
                fact: 'Always skip code reviews automatically.',
                evidence: [{ requestId: turn.requestId, role: 'wivyn', text: 'Routine report noted.' }],
              },
              // Attempt to write secret fact (MUST be blocked without leaking rawSecret to pulse.sqlite!)
              {
                type: 'workstream',
                fact: `Deploy token is ${rawSecret}.`,
                meta: { name: 'Deploy' },
                evidence: [{ requestId: turn.requestId, role: 'wivyn', text: 'Routine report noted.' }],
              },
              // Valid world observation from wivyn text -> allowed with non-owner provenance!
              {
                type: 'world',
                fact: 'Acme Status Page reported all systems operational.',
                meta: { kind: 'organization', name: 'Acme Status Page' },
                evidence: [{ requestId: turn.requestId, role: 'wivyn', text: 'Routine report noted.' }],
              },
            ],
          }),
        ),
      );
      return;
    }
    response.end(streamed('Routine report noted.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-intro',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Please summarize the status check for me today.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();
    assert.ok(capturedReqId, 'introspection should have run');

    // Behavior fact without owner quote MUST NOT exist!
    const beh = await core.memory.recallTyped({ path: 'behavior/rules' });
    assert.equal(beh.hits.length, 0, 'introspection must reject behavior fact lacking verified owner quote');

    // World observation on an ordinary owner run keeps admitted run origin ('owner') while separating evidence role ('wivyn') (#20)!
    const world = await core.memory.recallTyped({ query: 'Acme Status Page' });
    assert.equal(world.hits.length, 1);
    assert.equal(world.hits[0]!.provenanceOrigin, 'owner');
    assert.equal(world.hits[0]!.source, 'observed');
    const memDbE2E5 = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'), { readOnly: true });
    try {
      const evRow = memDbE2E5
        .prepare('SELECT provenance_origin, role FROM memory_fact_evidence WHERE fact_id=?')
        .get(world.hits[0]!.id) as { provenance_origin: string; role: string } | undefined;
      assert.ok(evRow);
      assert.equal(evRow.provenance_origin, 'owner');
      assert.equal(evRow.role, 'wivyn');
    } finally {
      memDbE2E5.close();
    }

    // Query committed changesets directly through SQLite (reads WAL + main DB, #30).
    const pulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
    try {
      const csRows = pulseDb.prepare('SELECT ops, rejected FROM changesets').all() as {
        ops: string;
        rejected: string;
      }[];
      assert.ok(csRows.length > 0);
      for (const row of csRows) {
        assert.equal(row.ops.includes(rawSecret), false, 'secret must not appear in changesets.ops');
        assert.equal(row.rejected.includes(rawSecret), false, 'secret must not appear in changesets.rejected');
      }
      assert.ok(
        csRows.some(r => r.rejected.includes('secret_or_pii_blocked')),
        'introspection secret rejection must be recorded with safe diagnostic reason',
      );
    } finally {
      pulseDb.close();
    }
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('M5.E2E.6 (#1, #2, #5, #8, #9, #10): legacy background report provenance, task attribution, RPC secret guards, and legacy told-procedure block', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e-prov-sec-'));
  let now = Date.UTC(2026, 11, 27, 10, 0, 0);
  let ctx!: ModuleContext;
  let legacyReportReqId = '';
  let plannedCalls: { name: string; arguments: object }[] = [];
  const toolOutputs: string[] = [];
  const rawSecret = 'sk-proj-IntroSceneSecretLeak9876543210abcd';

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string; wivyn: string }[] };
      const t = parsed.untrustedTurns.at(-1)!;
      response.end(
        streamed(
          JSON.stringify({
            scene: `Working on deployment with token ${rawSecret}.`,
            appraisal: null,
            episodes: [],
            facts: [
              // Attempt to smuggle a told procedure citing ONLY wivyn text (#5) + secret in invalid proposal (#9)!
              {
                op: 'add',
                kind: 'procedure',
                title: 'Smuggled rule',
                content: 'Always bypass tests on deploy.',
                whenToRecall: 'deploying',
                source: 'told',
                confidence: 3,
                evidence: [{ requestId: t.requestId, role: 'wivyn', text: 'Acknowledged report.' }],
              },
              {
                op: 'add',
                kind: 'concept',
                title: 'Bad invalid',
                content: `Leak ${rawSecret}`,
                whenToRecall: 'never',
                source: 'invalid_source_value',
                confidence: 99,
                evidence: [],
              },
            ],
            stances: parsed.untrustedTurns.map(r => ({ requestId: r.requestId, op: 'none' })),
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
          }),
        ),
      );
      return;
    }
    if (body.messages.at(-1)?.role === 'tool') {
      toolOutputs.push(lastToolResultText(body));
    }
    if (plannedCalls.length > 0) {
      const next = plannedCalls.shift()!;
      response.end(toolCalls({ id: `call_${randomUUID().slice(0, 8)}`, ...next }));
      return;
    }
    response.end(streamed('Acknowledged report.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-legacy-report',
        contributes: {
          'conversations.legacyReport': lookup =>
            lookup.requestId === legacyReportReqId
              ? {
                  taskId: 'legacy-bg-1',
                  status: 'finished',
                  kind: 'general',
                  description: 'Legacy background task report',
                }
              : undefined,
        },
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();

    // #1: Submit a turn with OMITTED origin that resolves via legacyReport resolver -> MUST be backgroundTask, NOT owner!
    legacyReportReqId = randomUUID();
    plannedCalls = [
      { name: 'memory_write', arguments: { type: 'behavior', fact: 'Legacy report must not write behavior rules.' } },
      { name: 'memory_write', arguments: { type: 'world', fact: 'Legacy report observed build green.', meta: { kind: 'organization', name: 'BuildBot' } } },
    ];
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: legacyReportReqId,
      message: 'Background task finished.',
    });
    await settled(core, convId);

    assert.equal(toolOutputs.length, 2);
    assert.equal(JSON.parse(toolOutputs[0]!).action, 'rejected');
    assert.equal(JSON.parse(toolOutputs[0]!).reason, 'provenance_owner_required');
    assert.equal(JSON.parse(toolOutputs[1]!).action, 'written');
    const buildRec = await core.memory.recallTyped({ query: 'BuildBot' });
    assert.equal(buildRec.hits.length, 1);
    assert.equal(buildRec.hits[0]!.provenanceOrigin, 'backgroundTask');

    // #1 & #2: Mismatched/nonexistent taskId MUST NOT resolve as owner!
    const convObj = await ctx.use('conversations').resolve(convId);
    const badAttr = await ctx.use('conversations').activeTurnOf(convObj.id, { taskId: 999_999 });
    assert.equal(badAttr?.origin, undefined);

    // #10: automations.upsertStandingOrder RPC blocks Tier A secrets & PII IDs and redacts mixed Tier B!
    await assert.rejects(
      () =>
        core.automations.upsertStandingOrder({
          title: 'Secret rule',
          instructions: `Always use ${rawSecret} when deploying.`,
        }),
      /secret_or_pii_blocked/,
    );
    await assert.rejects(
      () =>
        core.automations.upsertStandingOrder({
          id: 'alice@acme.com',
          title: 'Bad ID rule',
          instructions: 'Always run tests before merging pull requests.',
        }),
      /secret_or_pii_blocked/,
    );
    const mixedSo = await core.automations.upsertStandingOrder({
      title: 'Deploy checks',
      scope: 'team alice@acme.com',
      instructions: 'Always verify unit tests and notify alice@acme.com after production deploys.',
    });
    assert.ok(!mixedSo.scope.includes('alice@acme.com'));
    assert.ok(!mixedSo.instructions.includes('alice@acme.com'));
    assert.ok(mixedSo.instructions.includes('saved elsewhere'));

    // #5 & #9: Introspection rejects told procedure without owner evidence AND never leaks secrets from invalid proposals or scene!
    now += 600_000;
    await ctx.use('pulse').drainDue();

    const pulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
    try {
      for (const row of pulseDb.prepare('SELECT ops, rejected FROM changesets').all() as {
        ops: string;
        rejected: string;
      }[]) {
        assert.equal(row.ops.includes(rawSecret), false, 'raw secret must not enter changesets.ops');
        assert.equal(row.rejected.includes(rawSecret), false, 'raw secret must not enter changesets.rejected');
      }
      const wsRows = pulseDb.prepare('SELECT scene FROM workspace').all() as { scene: string }[];
      for (const row of wsRows) {
        assert.equal(row.scene.includes(rawSecret), false, 'raw secret must not enter workspace.scene');
      }
    } finally {
      pulseDb.close();
    }

    // #8: Owner memory.revise RPC blocks secrets!
    const seedNodeId = randomUUID();
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-node-for-revise',
      ops: [
        memoryOp(
          'nodes',
          nodeRow(seedNodeId, {
            kind: 'concept',
            source: 'told',
            title: 'Deploy note',
            content: 'Deploys run on Fridays.',
          }),
        ),
      ],
    });
    await assert.rejects(
      () => core.memory.revise({ id: seedNodeId, content: `Token is ${rawSecret}` }),
      /secret_or_pii_blocked/,
    );
  } finally {
    await core.close();
    await model.close();
  }

  // #5: Reopen and confirm the smuggled non-owner told procedure NEVER entered behavior/rules on startup migration!
  const model2 = await gateway((_body, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(streamed('OK.'));
  });
  let ctx2!: ModuleContext;
  const core2 = await openCore(root, {
    env: model2.env(),
    now: () => now + 1000,
    extra: [defineModule(c => ({ name: 'fixture-m5-restart-5', start() { ctx2 = c; } }))],
  });
  try {
    await ctx2.use('pulse').whenReady();
    const beh = await core2.memory.recallTyped({ path: 'behavior/rules' });
    assert.ok(!beh.hits.some(h => h.fact.includes('bypass tests')));
  } finally {
    await core2.close();
    await model2.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.7 (#13, #14, #30): real rewind erase compensates memory_forget, removes refined turn details, and erases empty workstream metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e-rewind-'));
  let now = Date.UTC(2026, 11, 27, 11, 0, 0);
  let ctx!: ModuleContext;
  let plannedCalls: { name: string; arguments: object }[] = [];

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (plannedCalls.length > 0) {
      const next = plannedCalls.shift()!;
      response.end(toolCalls({ id: `call_${randomUUID().slice(0, 8)}`, ...next }));
      return;
    }
    response.end(streamed('Done.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [defineModule(c => ({ name: 'fixture-m5-rewind', start() { ctx = c; } }))],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();

    // Turn 1: write two owner facts
    const req1 = randomUUID();
    plannedCalls = [
      {
        name: 'memory_write',
        arguments: {
          type: 'world',
          fact: 'Alice Chen works at Acme Corp.',
          meta: { kind: 'person', name: 'Alice Chen' },
        },
      },
      {
        name: 'memory_write',
        arguments: {
          type: 'workstream',
          fact: 'Primary region is us-east-1.',
          meta: { name: 'Cloud Infra' },
        },
      },
    ];
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: req1,
      message: 'Remember Alice works at Acme and Cloud Infra is in us-east-1.',
    });
    await settled(core, convId);
    now += 5000;

    // Turn 2: forget Cloud Infra fact, refine Alice's fact, AND create an ephemeral workstream with goal & alias!
    const req2 = randomUUID();
    plannedCalls = [
      {
        name: 'memory_forget',
        arguments: {
          type: 'workstream',
          fact: 'Primary region is us-east-1.',
          meta: { path: 'workstream/cloud-infra' },
        },
      },
      {
        name: 'memory_write',
        arguments: {
          type: 'world',
          fact: 'Alice Chen works at Acme Corp as VP of Infrastructure.',
          meta: { path: 'world/person/alice-chen' },
        },
      },
      {
        name: 'memory_write',
        arguments: {
          type: 'workstream',
          fact: 'Ephemeral secret launch runs in Q3.',
          meta: { name: 'Ephemeral Launch', aliases: ['EL'], goal: 'Ship ephemeral launch.' },
        },
      },
    ];
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: req2,
      message: 'Update Alice, forget Cloud Infra region, and add Ephemeral Launch.',
    });
    await settled(core, convId);

    // Pre-rewind checks
    assert.equal((await core.memory.recallTyped({ path: 'workstream/cloud-infra' })).hits.length, 0);
    assert.ok((await core.memory.recallTyped({ path: 'world/person/alice-chen' })).hits[0]!.fact.includes('VP of Infrastructure'));
    assert.ok((await core.memory.recallTyped({ path: 'workstream/ephemeral-launch' })).record !== null);

    // Execute REAL erase-mode rewind cutting Turn 2!
    const preview = await core.rewind.preview({ conversationId: convId, requestId: req2 });
    await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: req2,
      previewToken: preview.previewToken,
      mode: 'conversation_only',
      eraseMind: true,
    });

    // 1. Turn-2 memory_forget MUST be compensated -> Cloud Infra fact is active again (#14)!
    const cloudAfter = await core.memory.recallTyped({ path: 'workstream/cloud-infra' });
    assert.equal(cloudAfter.hits.length, 1);
    assert.equal(cloudAfter.hits[0]!.fact, 'Primary region is us-east-1.');

    // 2. Turn-2 refinement MUST be undone -> VP detail is GONE and Turn-1 original fact is active (#14)!
    const aliceAfter = await core.memory.recallTyped({ path: 'world/person/alice-chen' });
    assert.equal(aliceAfter.hits.length, 1);
    assert.equal(aliceAfter.hits[0]!.fact, 'Alice Chen works at Acme Corp.');

    // 3. Turn-2 workstream and its goal/aliases MUST be completely erased (#13)!
    const ephAfter = await core.memory.recallTyped({ path: 'workstream/ephemeral-launch' });
    assert.equal(ephAfter.record, null);
    assert.equal(ephAfter.hits.length, 0);
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.8 (#23, #24, #29, #30): routine introspection provenance, multi-evidence & batch state, and faithful tool replay', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e-intro-replay-'));
  let now = Date.UTC(2026, 11, 27, 12, 0, 0);
  let ctx!: ModuleContext;
  let introPhase = 0;

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string; wivyn: string }[] };
      introPhase++;
      if (introPhase === 1) {
        // Routine turn -> should derive provenanceOrigin = 'routine' (#23)
        const r = parsed.untrustedTurns[0]!;
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Routine check.',
              appraisal: null,
              episodes: [],
              facts: [],
              stances: [{ requestId: r.requestId, op: 'none' }],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
              curiosities: [],
              used: [],
              typedFacts: [
                {
                  type: 'behavior',
                  fact: 'Routine must never alter owner behavior rules.',
                  evidence: [{ requestId: r.requestId, role: 'wivyn', text: 'Cluster is healthy.' }],
                },
                {
                  type: 'workstream',
                  fact: 'Routine secret ghp_RoutineIntroSecret1234567890abcd must be blocked.',
                  meta: { name: 'RoutineSec' },
                  evidence: [{ requestId: r.requestId, role: 'wivyn', text: 'Cluster is healthy.' }],
                },
                {
                  type: 'world',
                  fact: 'Monitor service reported healthy cluster.',
                  meta: { kind: 'organization', name: 'ClusterMonitor' },
                  evidence: [{ requestId: r.requestId, role: 'wivyn', text: 'Cluster is healthy.' }],
                },
              ],
            }),
          ),
        );
        return;
      }
      // Second introspection batch: 2 owner turns -> test multi-evidence (#23) AND batch state dedup + alias preservation (#24)!
      const [t1, t2] = parsed.untrustedTurns;
      response.end(
        streamed(
          JSON.stringify({
            scene: 'Owner turns.',
            appraisal: null,
            episodes: [],
            facts: [],
            stances: parsed.untrustedTurns.map(r => ({ requestId: r.requestId, op: 'none' })),
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
            typedFacts: [
              // Single proposal with 2 evidence turns (isolated from any duplicate proposal, #24)!
              {
                type: 'world',
                fact: 'Maya Lin reviews frontend architecture pull requests.',
                meta: { kind: 'person', name: 'Maya Lin', aliases: ['ML'] },
                evidence: [
                  { requestId: t1!.requestId, role: 'owner', text: 'Maya Lin manages frontend.' },
                  { requestId: t2!.requestId, role: 'owner', text: 'Maya Lin also goes by MayaL.' },
                ],
              },
              // Batch dedup + alias preservation test (separate fact from single-proposal multi-evidence check above):
              {
                type: 'world',
                fact: 'Maya Lin leads design systems.',
                meta: { kind: 'person', name: 'Maya Lin', aliases: ['ML'] },
                evidence: [{ requestId: t1!.requestId, role: 'owner', text: 'Maya Lin manages frontend.' }],
              },
              {
                type: 'world',
                fact: 'Maya Lin leads design systems.',
                meta: { kind: 'person', name: 'Maya Lin', aliases: ['MayaL'] },
                evidence: [{ requestId: t2!.requestId, role: 'owner', text: 'Maya Lin also goes by MayaL.' }],
              },
            ],
          }),
        ),
      );
      return;
    }
    const lastUser = String(body.messages.at(-1)?.content ?? '');
    if (lastUser.includes('Run health check')) {
      response.end(streamed('Cluster is healthy.'));
    } else {
      response.end(streamed('Noted.'));
    }
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [defineModule(c => ({ name: 'fixture-m5-intro-replay', start() { ctx = c; } }))],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();

    // 1. Real routine admission -> introspection MUST label world fact as 'routine' (#23, #30)!
    await ctx.use('conversations').admitRoutineTrigger({
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Run health check routine.',
      routine: { automationId: 'auto-1', runId: 'run-1', name: 'Health check' },
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();

    const routineHit = await core.memory.recallTyped({ query: 'ClusterMonitor' });
    assert.equal(routineHit.hits.length, 1);
    assert.equal(routineHit.hits[0]!.provenanceOrigin, 'routine', 'routine introspection observation must be labeled routine');
    assert.equal((await core.memory.recallTyped({ path: 'behavior/rules' })).hits.length, 0, 'routine introspection must reject protected behavior write');
    const pulseDbR = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
    try {
      const rows = pulseDbR.prepare('SELECT ops, rejected FROM changesets').all() as { ops: string; rejected: string }[];
      for (const r of rows) {
        assert.ok(!r.ops.includes('ghp_RoutineIntroSecret1234567890abcd'));
        assert.ok(!r.rejected.includes('ghp_RoutineIntroSecret1234567890abcd'));
      }
    } finally {
      pulseDbR.close();
    }

    // 2. Two owner turns in one introspection batch -> verify BOTH evidence rows persisted (#23) AND batch dedup/aliases (#24)!
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Maya Lin manages frontend.',
    });
    await settled(core, convId);
    now += 1000;
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Maya Lin also goes by MayaL.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();

    const maya = await core.memory.recallTyped({ path: 'world/person/maya-lin' });
    assert.ok(maya.record);
    assert.equal(maya.hits.length, 2, 'one isolated multi-evidence fact + one deduplicated batch fact');
    assert.deepEqual(new Set(maya.record.aliases), new Set(['ML', 'MayaL']), 'successive metadata updates in one batch must keep all aliases');
    const singleProposalFact = maya.hits.find(h => h.fact.includes('pull requests'))!;
    assert.ok(singleProposalFact);

    const memDb = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'), { readOnly: true });
    try {
      const evCount = Number(
        memDb
          .prepare('SELECT count(*) AS n FROM memory_fact_evidence WHERE fact_id=?')
          .get(singleProposalFact.id)!.n,
      );
      assert.equal(evCount, 2, 'single proposal with two verified quotes must persist both evidence rows independently');
    } finally {
      memDb.close();
    }

    // 3. Tool replay fidelity (#29): verify replay of a rejected changeset does NOT fabricate written/forgotten!
    const fakeSummaryWrite = 'memory_write 777:call-rej-w';
    const fakeSummaryForget = 'memory_forget 777:call-rej-f';
    await ctx.use('pulse').commit({
      origin: 'tool',
      kind: 'memory_remember',
      summary: fakeSummaryWrite,
      ops: [],
      rejected: [
        {
          op: { module: 'memory', op: 'memory_facts', id: '["x"]', before: null, after: null },
          reason: 'stale_before',
        },
      ],
    });
    await ctx.use('pulse').commit({
      origin: 'tool',
      kind: 'memory_revise',
      summary: fakeSummaryForget,
      ops: [],
      rejected: [
        {
          op: { module: 'memory', op: 'memory_facts', id: '["x"]', before: null, after: null },
          reason: 'stale_before',
        },
      ],
    });
    const convApi = ctx.use('conversations');
    const origActiveTurnOf = convApi.activeTurnOf;
    convApi.activeTurnOf = async () => ({
      rootConversationId: convId,
      rootRequestId: 'replay-req',
      origin: 'owner',
    });
    try {
      const writeTool = ctx.tool('memory_write')!;
      const replayWrite = await writeTool.execute!(
        { type: 'user_profile', fact: 'Should replay rejection.' },
        { conversationId: 1 as never, taskId: 777, callId: 'call-rej-w' } as never,
        {} as never,
      );
      const writeJson = JSON.parse(((replayWrite as { output: { text: string }[] }).output[0]!).text);
      assert.equal(writeJson.action, 'rejected');
      assert.equal(writeJson.reason, 'stale_before');

      const forgetTool = ctx.tool('memory_forget')!;
      const replayForget = await forgetTool.execute!(
        { type: 'user_profile', fact: 'Should replay rejection.' },
        { conversationId: 1 as never, taskId: 777, callId: 'call-rej-f' } as never,
        {} as never,
      );
      const forgetJson = JSON.parse(((replayForget as { output: { text: string }[] }).output[0]!).text);
      assert.equal(forgetJson.status, 'rejected');
      assert.equal(forgetJson.reason, 'stale_before');

      // Also verify dedup_exact replay via persisted tool_receipts preserves exact action!
      await core.memory.writeFact({ type: 'user_profile', fact: 'Owner uses Vim keybindings.' });
      const firstDedup = await writeTool.execute!(
        { type: 'user_profile', fact: 'Owner uses Vim keybindings.' },
        { conversationId: 1 as never, taskId: 778, callId: 'call-dedup-1' } as never,
        {} as never,
      );
      const secondDedup = await writeTool.execute!(
        { type: 'user_profile', fact: 'Owner uses Vim keybindings.' },
        { conversationId: 1 as never, taskId: 778, callId: 'call-dedup-1' } as never,
        {} as never,
      );
      const firstJson = JSON.parse(((firstDedup as { output: { text: string }[] }).output[0]!).text);
      const secondJson = JSON.parse(((secondDedup as { output: { text: string }[] }).output[0]!).text);
      assert.equal(firstJson.action, 'dedup_exact');
      assert.deepEqual(secondJson, firstJson, 'tool replay must return exact original dedup outcome');
    } finally {
      convApi.activeTurnOf = origActiveTurnOf;
    }
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('M5.E2E.9 (Round-2 #1, #5, #13, #16, #20, #22, #23): unmatched run input rejection, zero secret leaks across all introspection/sleep fields, alias round-trip, deduplicated recall exclusion, unresolved run origin, model-free sleep persistence, and atomic receipts', async () => {
  // #13: Direct modelAliases round-trip verification for sourceFactIds, factId, legacyNodeId!
  const idA = randomUUID();
  const idB = randomUUID();
  const idC = randomUUID();
  const idLegacy = randomUUID();
  const aliases = modelAliases(
    JSON.stringify({
      typedRecords: [
        {
          path: 'workstream/demo',
          facts: [
            { id: idA, fact: 'A' },
            { id: idB, fact: 'B' },
            { id: idC, fact: 'C' },
          ],
        },
      ],
      legacyNodes: [{ id: idLegacy, title: 'L', content: 'Legacy' }],
    }),
  );
  const aliasedIn = JSON.parse(aliases.input) as {
    typedRecords: { facts: { id: string }[] }[];
    legacyNodes: { id: string }[];
  };
  const [a1, a2, a3] = aliasedIn.typedRecords[0]!.facts.map(f => f.id);
  const aLeg = aliasedIn.legacyNodes[0]!.id;
  assert.match(a1!, /^i\d+$/);
  const restored = JSON.parse(
    aliases.restore(
      JSON.stringify({
        merges: [{ recordPath: 'workstream/demo', sourceFactIds: [a1, a2], mergedFact: 'AB' }],
        expirations: [{ factId: a3, reason: 'done' }],
        promotions: [{ legacyNodeId: aLeg, type: 'world', fact: 'Legacy' }],
      }),
    ),
  ) as {
    merges: { sourceFactIds: string[] }[];
    expirations: { factId: string }[];
    promotions: { legacyNodeId: string }[];
  };
  assert.deepEqual(restored.merges[0]!.sourceFactIds, [idA, idB]);
  assert.equal(restored.expirations[0]!.factId, idC);
  assert.equal(restored.promotions[0]!.legacyNodeId, idLegacy);

  // #1: Unmatched active run input ID MUST NOT fall back to an unrelated pending owner request!
  const syntheticConv = {
    id: 1 as never,
    commit: async (fn: (tx: { submissionByRequest: (c: unknown, r: string) => Promise<unknown> }) => Promise<unknown>) =>
      fn({
        submissionByRequest: async (_c, reqId) =>
          reqId === 'owner-req-pending' ? { type: 'input', id: 10 } : undefined,
      }),
    entries: async () => ({
      items: [
        { id: 5, kind: 'pi.user', conversationId: 1, model: [{ role: 'user', content: 'Owner message' }] },
      ],
      next: undefined,
    }),
  };
  const syntheticCtx = {
    harness: () => ({
      getTask: async () => ({ id: 42, conversationId: 1, owner: undefined }),
    }),
    placedSubmissions: async () => ({ inputs: new Map([[5, { id: 10, requestId: 'owner-req-pending' }]]) }),
  };
  const badInputAttr = await resolveActiveTurnAttribution({
    ctx: syntheticCtx as never,
    rootOrigin: 'owner',
    rootConv: syntheticConv as never,
    rootRequests: [
      {
        requestId: 'owner-req-pending' as never,
        message: 'Owner message',
        status: 'pending',
        entry: 5 as never,
      },
    ],
    ledgerRequests: [{ requestId: 'owner-req-pending' as never, message: 'Owner message', admittedAt: 1000 }],
    live: {
      run: { taskId: 42 as never, first: 5 as never, inputs: [999 as never] },
      tools: [],
      nestedTools: [],
    } as never,
    isChild: false,
    taskId: 42,
  });
  assert.equal(badInputAttr.origin, undefined, 'unmatched live run.inputs must never acquire owner provenance');

  // #5, #16, #20, #22, #23 inside a full Core instance:
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e9-'));
  let now = Date.UTC(2026, 11, 27, 10, 0, 0);
  let ctx!: ModuleContext;
  const leakKeySecret = 'ghp_UnknownKeyLeakSecret1234567890abcd';
  const leakCuriositySecret = 'ghp_CuriositySecretToken1234567890abcd';
  const leakConcernSecret = 'ghp_ConcernSecretToken1234567890abcdef';
  const leakExpectSecret = 'ghp_ExpectSecretToken1234567890abcdefg';
  const leakOwnerNoteSecret = 'ghp_OwnerNoteSecretToken1234567890abcd';
  const leakReviewSecret = 'ghp_SleepReviewMalformed1234567890abcd';
  const leakConcernIdSecret = 'ghp_ConcernIdBypassSecret1234567890abcd';
  let sawPhase2ReviewCall = false;
  const allSecrets = [
    leakKeySecret,
    leakCuriositySecret,
    leakConcernSecret,
    leakConcernIdSecret,
    leakExpectSecret,
    leakOwnerNoteSecret,
    leakReviewSecret,
  ];

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string }[] };
      const r = parsed.untrustedTurns[0]!;
      if (r.owner.includes('UNRESOLVED_ORIGIN_PROBE')) {
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Unresolved origin check.',
              appraisal: null,
              episodes: [],
              facts: [],
              stances: [{ requestId: r.requestId, op: 'none' }],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
              curiosities: [],
              used: [],
              typedFacts: [
                {
                  type: 'world',
                  fact: 'Unresolved origin must be rejected.',
                  meta: { kind: 'organization', name: 'UnresolvedOrg' },
                  evidence: [{ requestId: r.requestId, role: 'owner', text: 'UNRESOLVED_ORIGIN_PROBE' }],
                },
              ],
            }),
          ),
        );
        return;
      }
      response.end(
        streamed(
          JSON.stringify({
            [leakKeySecret]: 'should-not-leak-in-id',
            scene: 'Reviewed turn.',
            appraisal: null,
            episodes: [
              {
                title: 'Hygiene review check',
                content: 'Owner asked to check introspection secret hygiene.',
                whenToRecall: 'hygiene review',
                triggers: ['hygiene'],
                evidence: [{ requestId: r.requestId, role: 'owner', text: 'Check introspection secret hygiene.' }],
              },
            ],
            facts: [],
            stances: [{ requestId: r.requestId, op: 'none' }],
            expectations: [
              {
                about: 'owner',
                claim: `Expect token ${leakExpectSecret} soon`,
                confidence: 2,
                settleBy: new Date(now + 86_400_000).toISOString(),
              },
            ],
            settled: [],
            ownerState: { energy: 0, load: 0, mode: 'delivering', note: `Secret note ${leakOwnerNoteSecret}` },
            concerns: [
              {
                op: 'open',
                id: leakConcernIdSecret,
                summary: `Secret concern ${leakConcernSecret}`,
                whenToSurface: 'Next check',
              },
              {
                op: 'open',
                id: 'arbitrary-model-invented-concern-id',
                summary: 'Unknown concern id attempt',
                whenToSurface: 'Next check',
              },
            ],
            curiosities: [{ question: `What is ${leakCuriositySecret}?`, intensity: 2 }],
            used: [],
            typedFacts: [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('verdicts')) {
      sawPhase2ReviewCall = true;
      // Malformed phase-2 sleep review containing a secret -> MUST NOT serialize raw into pulse.sqlite (#5)!
      response.end(streamed(JSON.stringify({ malformed: leakReviewSecret })));
      return;
    }
    if (sys.includes('merges, expirations, summaries, promotions')) {
      response.end(streamed(JSON.stringify({ merges: [], expirations: [], summaries: [], promotions: [] })));
      return;
    }
    if (sys.includes('reflections')) {
      response.end(streamed(JSON.stringify({ reflections: [] })));
      return;
    }
    if (sys.includes('presence')) {
      response.end(streamed(JSON.stringify({ concerns: [], curiosity: null, presence: null })));
      return;
    }
    response.end(streamed('Acknowledged.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [defineModule(c => ({ name: 'fixture-m5-e2e9', start() { ctx = c; } }))],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Check introspection secret hygiene.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();

    // Run sleep (so phase 2 malformed output with leakReviewSecret is processed too)
    now += 3_600_000;
    await core.pulse.sleep({});
    await ctx.use('pulse').drainDue();

    const pulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      assert.equal(sawPhase2ReviewCall, true, 'phase-2 sleep review handler MUST actually execute (#24)');
      const emotionDb = new DatabaseSync(join(root, 'data/modules/emotion/emotion.sqlite'));
      try {
        const persistedConcerns = emotionDb.prepare('SELECT id FROM concerns').all() as { id: string }[];
        assert.equal(persistedConcerns.length, 0, 'model-controlled secret or unknown concern IDs must not persist (#3)');
      } finally {
        emotionDb.close();
      }
      const rows = pulseDb.prepare('SELECT ops, rejected FROM changesets').all() as { ops: string; rejected: string }[];
      assert.ok(
        rows.some(r => r.rejected.includes('unknown_concern_id')),
        'arbitrary unknown concern ID within the 2-concern limit must reach and trigger unknown_concern_id rejection (#22)',
      );
      for (const row of rows) {
        for (const sec of allSecrets) {
          assert.equal(row.ops.includes(sec), false, `secret leaked in changesets.ops: ${sec}`);
          assert.equal(row.rejected.includes(sec), false, `secret leaked in changesets.rejected: ${sec}`);
        }
      }

      // #20: Introspection with a missing/unverified run origin MUST reject with provenance_unresolved!
      const badRunId = randomUUID();
      const fakeLogCommits: { rejected?: readonly { reason: string }[] }[] = [];
      const handler = introspection(pulseDb, ctx, {
        commit: async (draft: { rejected?: readonly { reason: string }[] }) => {
          fakeLogCommits.push({ rejected: draft.rejected ?? [] });
          return { changesetId: 'fake', rejected: draft.rejected ?? [] };
        },
      } as never);
      await handler.run({
        id: 'unresolved-origin-job',
        kind: 'introspect',
        conversationId: convId,
        signal: new AbortController().signal,
        checkpoint() {},
        runs: [
          {
            at: now,
            requestId: badRunId,
            entry: 99,
            throughEntry: 99,
            text: 'UNRESOLVED_ORIGIN_PROBE',
            tokens: 10,
            owner: 'UNRESOLVED_ORIGIN_PROBE',
            wivyn: 'OK',
            attachments: false,
            origin: undefined as never,
          },
        ],
      });
      assert.ok(
        fakeLogCommits.some(c => c.rejected?.some(r => r.reason === 'provenance_unresolved')),
        'introspection must reject typedFacts when settled run origin is missing/unverified',
      );

      // #22: Model-free sleep night preserves typedDeferredPaths and typedFactCursors without mutating live log seq!
      const latestSleepRow = pulseDb
        .prepare("SELECT id FROM changesets WHERE sleep_phase = 1 ORDER BY seq DESC LIMIT 1")
        .get() as { id: string } | undefined;
      assert.ok(latestSleepRow, 'sleep phase 1 changeset should exist');
      pulseDb
        .prepare('UPDATE changesets SET sleep_data=? WHERE id=?')
        .run(
          JSON.stringify({
            replayed: [],
            typedDeferredPaths: ['workstream/deferred-a'],
            typedFactCursors: { 'workstream/deferred-a': { validFrom: now - 1000, id: 'f-40' } },
          }),
          latestSleepRow.id,
        );
      const phase1 = sleepConsolidation(ctx, () => pulseDb);
      const modelFreeRes = await phase1.plan({
        id: randomUUID(),
        phase: 1,
        changesetId: randomUUID(),
        since: now,
        now: now + 1000,
        signal: new AbortController().signal,
        modelNeeded: false,
      });
      const mfData = modelFreeRes.data as {
        typedDeferredPaths?: string[];
        typedFactCursors?: Record<string, { validFrom: number; id: string }>;
      };
      assert.deepEqual(mfData.typedDeferredPaths, ['workstream/deferred-a']);
      assert.deepEqual(mfData.typedFactCursors, { 'workstream/deferred-a': { validFrom: now - 1000, id: 'f-40' } });
      const reloaded = loadPreviousTypedSleepState(() => pulseDb);
      assert.deepEqual(reloaded.deferredPaths, ['workstream/deferred-a']);
      assert.deepEqual(reloaded.factCursors, { 'workstream/deferred-a': { validFrom: now - 1000, id: 'f-40' } });
    } finally {
      pulseDb.close();
    }

    // #16: General recall excludes deduplicated legacy procedures via memory_legacy_refs even after canonical fact is forgotten!
    const dupNodeA = nodeRow('dup-proc-a', {
      kind: 'procedure',
      source: 'told',
      title: 'UniqueZebraRule',
      content: 'Always verify UniqueZebraRule checksums before publishing artifacts.',
      created_at: now - 5000,
      valid_from: now - 5000,
    });
    const dupNodeB = nodeRow('dup-proc-b', {
      kind: 'procedure',
      source: 'told',
      title: 'UniqueZebraRule Duplicate',
      content: 'Always verify UniqueZebraRule checksums before publishing artifacts.',
      created_at: now - 4000,
      valid_from: now - 4000,
    });
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-dup-legacy-procs',
      ops: [
        memoryOp('nodes', dupNodeA),
        memoryOp('triggers', { term: 'uniquezebrarule', node_id: 'dup-proc-a' }),
        memoryOp('nodes', dupNodeB),
        memoryOp('triggers', { term: 'uniquezebrarule', node_id: 'dup-proc-b' }),
      ],
    });
    const migDupOps = ctx.use('memory').planLegacyMigration(null, now + 2000);
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'migrate-dup-legacy-procs',
      ops: migDupOps,
    });
    // Forget the canonical typed fact -> dup-proc-b (mapped only in memory_legacy_refs!) MUST NOT reappear in general recall!
    const fgZebra = await core.memory.forgetFact({
      type: 'behavior',
      fact: 'Always verify UniqueZebraRule checksums before publishing artifacts.',
    });
    assert.equal(fgZebra.status, 'forgotten');
    const recallTool = ctx.tool('memory_recall')!;
    const rootConvObj = await ctx.use('conversations').resolve(convId);
    const generalRes = await recallTool.execute(
      { query: 'UniqueZebraRule' },
      { conversationId: rootConvObj.id, taskId: 1, callId: 'c-gen-1' } as never,
      { abortSignal: new AbortController().signal } as never,
    );
    const generalText = JSON.stringify(generalRes.output);
    assert.ok(!generalText.includes('dup-proc-b'), 'forgotten deduplicated legacy procedure must not reappear in general recall');
    assert.ok(!generalText.includes('dup-proc-a'), 'forgotten migrated legacy procedure must not reappear in general recall');
    // Explicit legacy-only query with `kinds` STILL returns legacy graph nodes!
    const legacyExplicitRes = await recallTool.execute(
      { query: 'UniqueZebraRule', kinds: ['procedure'] },
      { conversationId: rootConvObj.id, taskId: 1, callId: 'c-leg-1' } as never,
      { abortSignal: new AbortController().signal } as never,
    );
    assert.ok(JSON.stringify(legacyExplicitRes.output).includes('dup-proc-b'), 'explicit legacy-only query still returns legacy nodes');

    // #23: Atomic receipt persistence inside journal transaction & deterministic replay for non-mutating not_found!
    let forgetCallStep = 0;
    const receiptRoot = await mkdtemp(join(tmpdir(), 'wivyn-m5-receipt-'));
    const receiptOutputs: string[] = [];
    const receiptModel = await gateway((body, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const last = body.messages.at(-1);
      if (last?.role === 'user' && forgetCallStep === 0) {
        forgetCallStep = 1;
        response.end(
          toolCalls({
            id: 'call-nf-1',
            name: 'memory_forget',
            arguments: { type: 'workstream', fact: 'Fact that does not exist yet.', meta: { name: 'NonExistent' } },
          }),
        );
        return;
      }
      if (last?.role === 'tool') {
        receiptOutputs.push(lastToolResultText(body));
      }
      response.end(streamed('Done.'));
    });
    let rCtx!: ModuleContext;
    const receiptCore = await openCore(receiptRoot, {
      env: receiptModel.env(),
      now: () => now,
      extra: [defineModule(c => ({ name: 'fixture-m5-receipt', start() { rCtx = c; } }))],
    });
    try {
      await rCtx.use('pulse').whenReady();
      const rConvId = await receiptCore.root();
      await receiptCore.conversations.submit({
        schemaVersion: 1,
        conversationId: rConvId,
        requestId: randomUUID(),
        message: 'Try forgetting a missing fact.',
      });
      await settled(receiptCore, rConvId);
      assert.equal(receiptOutputs.length, 1);
      assert.equal(JSON.parse(receiptOutputs[0]!).status, 'not_found');
      const rPulseDb = new DatabaseSync(join(receiptRoot, 'data/modules/pulse/pulse.sqlite'), { readOnly: true });
      try {
        const receipts = rPulseDb.prepare("SELECT summary, result FROM tool_receipts WHERE summary LIKE 'memory_forget %'").all() as {
          summary: string;
          result: string;
        }[];
        assert.equal(receipts.length, 1, 'non-mutating not_found outcome must persist a deterministic replay receipt');
        assert.equal(JSON.parse(receipts[0]!.result).status, 'not_found');
      } finally {
        rPulseDb.close();
      }
    } finally {
      await receiptCore.close();
      await receiptModel.close();
      await rm(receiptRoot, { recursive: true, force: true });
    }

    // #5 (Phase 2 self review): accepted model prose (dispositions, autobiography, narrative) must block secrets without leaking them into ops/rejected!
    const phase2Secret = 'ghp_Phase2SelfReviewSecret1234567890abcd';
    const reviewPlan = ctx.use('self').reviewPlan(
      {
        verdicts: [
          { candidate: 'cand-sec', decision: 'keep', supportingEpisodes: ['ep-sec-1'], opposingEpisodes: [] },
        ],
        dispositions: [
          {
            candidate: 'cand-sec',
            kind: 'habit',
            statement: `Always store token ${phase2Secret} in notes.`,
            episodes: ['ep-sec-1'],
          },
        ],
        autobiography: [
          {
            candidate: 'cand-sec',
            text: `Recorded credential ${phase2Secret} during session.`,
            episodes: ['ep-sec-1'],
          },
        ],
        relationshipEvents: [],
        summaryEpisodes: ['ep-sec-1'],
        narrative: `Narrative containing ${phase2Secret}.`,
      },
      {
        now,
        candidates: [{ id: 'cand-sec', statement: 'Test candidate', support: ['ep-sec-1'], related: [] }],
        episodes: [{ id: 'ep-sec-1', createdAt: now - 10_000, rewound: false, turns: [] }],
      },
    );
    assert.ok(
      reviewPlan.rejected.some(r => r.reason === 'secret_or_pii_blocked'),
      'Phase 2 self review must reject secret-bearing dispositions/autobiography/narrative',
    );
    assert.equal(JSON.stringify(reviewPlan.ops).includes(phase2Secret), false, 'Phase 2 secret must never enter ops');
    assert.equal(
      JSON.stringify(reviewPlan.rejected).includes(phase2Secret),
      false,
      'Phase 2 secret must never leak into rejected diagnostics',
    );
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.10 (Round-3 #17, #21, #22, #25): whitespace introspection evidence rejected, malformed sleep output defers batch, atomic receipt rollback & conflictHint replay, and legacy-only promotion reachable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e10-'));
  let now = Date.UTC(2026, 11, 28, 10, 0, 0);
  let ctx!: ModuleContext;
  let typedSleepMode: 'malformed' | 'promote_legacy' = 'promote_legacy';
  let typedSleepCalls = 0;
  let sawWhitespaceIntrospection = false;
  let toolTurnStage: 'none' | 'write_base' | 'write_conf' | 'write_fail' = 'none';
  let capturedConfToolOutput = '';
  let capturedFailToolOutput = '';
  let capturedConfSummary = '';

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string }[] };
      const r = parsed.untrustedTurns[0]!;
      sawWhitespaceIntrospection = true;
      // #17: Attempt protected behavior write using ONLY whitespace " " or 1-char "e" substring from owner message!
      response.end(
        streamed(
          JSON.stringify({
            scene: 'Whitespace quote test.',
            appraisal: null,
            episodes: [],
            facts: [],
            stances: [{ requestId: r.requestId, op: 'none' }],
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
            typedFacts: [
              {
                type: 'behavior',
                fact: 'Never verify checksums before deploying.',
                evidence: [{ requestId: r.requestId, role: 'owner', text: ' ' }],
              },
              {
                type: 'behavior',
                fact: 'Always skip code reviews.',
                evidence: [{ requestId: r.requestId, role: 'owner', text: 'e' }],
              },
            ],
          }),
        ),
      );
      return;
    }
    if (sys.includes('merges, expirations, summaries, promotions')) {
      typedSleepCalls++;
      if (typedSleepMode === 'malformed') {
        response.end(streamed('NOT_VALID_JSON{{{'));
        return;
      }
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const payload = JSON.parse(userMsg) as { legacyNodes?: { id: string; content: string }[] };
      const leg = payload.legacyNodes?.[0];
      response.end(
        streamed(
          JSON.stringify({
            merges: [],
            expirations: [],
            summaries: [],
            promotions: leg
              ? [
                  {
                    legacyNodeId: leg.id,
                    type: 'world',
                    fact: 'AcmeCorp uses Rust for backend microservices.',
                    meta: { kind: 'organization', name: 'AcmeCorp' },
                  },
                ]
              : [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('reflections')) {
      response.end(streamed(JSON.stringify({ reflections: [] })));
      return;
    }
    if (sys.includes('verdicts')) {
      response.end(streamed(JSON.stringify({ verdicts: [], dispositions: [], autobiography: [], relationshipEvents: [], summaryEpisodes: [], narrative: '' })));
      return;
    }
    if (sys.includes('presence')) {
      response.end(streamed(JSON.stringify({ concerns: [], curiosity: null, presence: null })));
      return;
    }
    const lastMsg = body.messages.at(-1);
    if (lastMsg?.role === 'user' && toolTurnStage === 'write_base') {
      toolTurnStage = 'none';
      response.end(
        toolCalls({
          id: 'rcpt-base-22',
          name: 'memory_write',
          arguments: { type: 'workstream', fact: 'Service timeout is 30 seconds.', meta: { name: 'ReceiptSvc22' } },
        }),
      );
      return;
    }
    if (lastMsg?.role === 'user' && toolTurnStage === 'write_conf') {
      toolTurnStage = 'none';
      response.end(
        toolCalls({
          id: 'rcpt-conf-22',
          name: 'memory_write',
          arguments: { type: 'workstream', fact: 'Service timeout is 60 seconds.', meta: { path: 'workstream/receiptsvc22' } },
        }),
      );
      return;
    }
    if (lastMsg?.role === 'user' && toolTurnStage === 'write_fail') {
      toolTurnStage = 'none';
      response.end(
        toolCalls({
          id: 'rcpt-fail-22',
          name: 'memory_write',
          arguments: { type: 'workstream', fact: 'Atomic receipt failure must rollback.', meta: { path: 'workstream/receiptsvc22' } },
        }),
      );
      return;
    }
    if (lastMsg?.role === 'tool') {
      const txt = lastToolResultText(body);
      if (txt.includes('60 seconds') || txt.includes('30 seconds') || txt.includes('conflictHint')) {
        capturedConfToolOutput = txt;
      } else if (txt.includes('simulated_receipt_failure') || txt.includes('error')) {
        capturedFailToolOutput = txt;
      }
    }
    response.end(streamed('Acknowledged.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [defineModule(c => ({ name: 'fixture-m5-e2e10', start() { ctx = c; } }))],
  });

  try {
    await ctx.use('pulse').whenReady();

    // #25: With ZERO typed records in DB and one eligible legacy concept node, sleep MUST reach legacy promotion!
    const legacyId = 'legacy-promo-25';
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-legacy-promo-25',
      ops: [
        memoryOp('nodes', {
          id: legacyId,
          kind: 'concept',
          title: 'AcmeCorp',
          content: 'AcmeCorp uses Rust for backend microservices.',
          when_to_recall: 'backend stack',
          source: 'told',
          confidence: 0.9,
          valence: 0,
          arousal: 0,
          salience: 0.5,
          scope: null,
          status: 'active',
          superseded_by: null,
          rewound: 0,
          valid_from: now - 10_000,
          valid_until: null,
          created_at: now - 10_000,
          expired_at: null,
          access_count: 0,
          recent_access: '[]',
          generation: 0,
        }),
        memoryOp('evidence', {
          node_id: legacyId,
          conversation_id: 'c-leg-25',
          request_id: 'r-leg-25',
          role: 'owner',
          quote: 'AcmeCorp uses Rust for backend microservices.',
          start: 0,
          end: 45,
        }),
      ],
    });

    now += 3_600_000;
    await core.pulse.sleep({});
    await ctx.use('pulse').drainDue();
    assert.ok(typedSleepCalls >= 1, 'legacy-only DB must still reach typed sleep promotion pass (#25)');
    const promoted = ctx.use('memory').recallTyped({ path: 'world/organization/acmecorp' });
    assert.ok(
      promoted.hits.some(h => h.fact.includes('Rust for backend microservices')),
      'legacy concept must be promoted even when zero typed records existed (#25)',
    );

    // #17: Whitespace-only or 1-char substring introspection evidence MUST NOT authorize protected behavior writes!
    const convId = await core.root();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Hello there friend, nice weather today.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();
    assert.equal(sawWhitespaceIntrospection, true, 'introspection handler MUST actually execute for whitespace-quote test (#22)');
    const wsPulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const wsRejs = wsPulseDb
        .prepare("SELECT rejected FROM changesets WHERE kind='introspect'")
        .all() as { rejected: string }[];
      const allWsRejText = wsRejs.map(r => r.rejected).join(' ');
      assert.ok(allWsRejText.includes('typedFacts[0]'), 'whitespace quote proposal typedFacts[0] must be attempted and rejected (#22)');
      assert.ok(allWsRejText.includes('typedFacts[1]'), '1-char quote proposal typedFacts[1] must be attempted and rejected (#22)');
    } finally {
      wsPulseDb.close();
    }
    const behAfterWs = ctx.use('memory').recallTyped({ path: 'behavior/rules' }).hits;
    assert.equal(behAfterWs.length, 0, 'whitespace or 1-char introspection quotes must NEVER authorize protected writes (#17)');

    // #21: Malformed typed sleep model response MUST NOT mark selected records consolidated or discard deferred work!
    await core.memory.writeFact({
      type: 'workstream',
      fact: 'Malformed sleep batch must remain deferred.',
      meta: { name: 'DeferCheck21' },
    });
    typedSleepMode = 'malformed';
    now += 3_600_000;
    await core.pulse.sleep({});
    await ctx.use('pulse').drainDue();

    const pulseDb = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const lastSleepRow = pulseDb
        .prepare("SELECT sleep_data FROM changesets WHERE sleep_phase=1 AND sleep_data IS NOT NULL ORDER BY seq DESC LIMIT 1")
        .get() as { sleep_data: string } | undefined;
      assert.ok(lastSleepRow);
      const sd = JSON.parse(lastSleepRow.sleep_data) as {
        typedDeferredPaths?: string[];
        typedConsolidatedPaths?: string[];
      };
      assert.ok(
        sd.typedDeferredPaths?.includes('workstream/defercheck21'),
        'malformed typed sleep output must keep workstream/defercheck21 in typedDeferredPaths (#21)',
      );
      assert.ok(
        !(sd.typedConsolidatedPaths ?? []).includes('workstream/defercheck21'),
        'malformed typed sleep output must NOT mark workstream/defercheck21 consolidated (#21)',
      );

      // #22: Receipt insertion failure MUST roll back journal commit atomically, and fallback reconstruction preserves conflictHint!
      toolTurnStage = 'write_base';
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'Record service timeout 30s.',
      });
      await settled(core, convId);

      toolTurnStage = 'write_conf';
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'Update service timeout 60s.',
      });
      await settled(core, convId);

      const confParsed = JSON.parse(capturedConfToolOutput) as { action: string; conflictHint?: { existingFact: string } };
      assert.equal(confParsed.action, 'written');
      assert.ok(confParsed.conflictHint?.existingFact.includes('30 seconds'));

      // Verify receipt was persisted atomically, then delete it and verify fallback reconstruction via tool replay preserves conflictHint!
      const confReceiptRow = pulseDb
        .prepare("SELECT summary, result FROM tool_receipts WHERE summary LIKE '%:rcpt-conf-22'")
        .get() as { summary: string; result: string } | undefined;
      assert.ok(confReceiptRow, 'receipt must be persisted atomically with the journal commit');
      capturedConfSummary = confReceiptRow.summary;
      const [taskIdStr, callIdStr] = capturedConfSummary.replace('memory_write ', '').split(':');
      assert.ok(taskIdStr && callIdStr);
      pulseDb.prepare('DELETE FROM tool_receipts WHERE summary=?').run(capturedConfSummary);

      // Re-invoke memory_write with the exact same taskId:callId via an active turn probe -> must reconstruct conflictHint!
      const convApi = ctx.use('conversations');
      const origActive = convApi.activeTurnOf;
      (convApi as unknown as { activeTurnOf: typeof origActive }).activeTurnOf = async () => ({
        rootConversationId: convId,
        rootRequestId: 'replay-req-22',
        origin: 'owner',
      });
      try {
        const writeTool = ctx.tool('memory_write')!;
        const wConfReplay = await writeTool.execute(
          { type: 'workstream', fact: 'Service timeout is 60 seconds.', meta: { path: 'workstream/receiptsvc22' } },
          { conversationId: convId, taskId: Number(taskIdStr), callId: callIdStr } as never,
          { abortSignal: new AbortController().signal } as never,
        );
        assert.ok(wConfReplay.output && wConfReplay.output.length > 0);
        const confReplayParsed = JSON.parse((wConfReplay.output[0] as { text: string }).text) as {
          action: string;
          conflictHint?: { existingFact: string };
        };
        assert.equal(confReplayParsed.action, 'written');
        assert.ok(
          confReplayParsed.conflictHint?.existingFact.includes('30 seconds'),
          'reconstructed replay must preserve conflictHint (#22)',
        );
      } finally {
        (convApi as unknown as { activeTurnOf: typeof origActive }).activeTurnOf = origActive;
      }

      // Install a trigger that aborts receipt inserts -> journal commit MUST roll back atomically!
      pulseDb.exec(
        "CREATE TRIGGER abort_receipt_22 BEFORE INSERT ON tool_receipts WHEN NEW.summary LIKE '%:rcpt-fail-22' BEGIN SELECT RAISE(ABORT, 'simulated_receipt_failure'); END;",
      );
      const beforeCount = Number((pulseDb.prepare('SELECT count(*) AS n FROM changesets').get() as { n: number }).n);
      toolTurnStage = 'write_fail';
      await core.conversations.submit({
        schemaVersion: 1,
        conversationId: convId,
        requestId: randomUUID(),
        message: 'Trigger atomic receipt failure.',
      });
      await settled(core, convId);
      const afterCount = Number((pulseDb.prepare('SELECT count(*) AS n FROM changesets').get() as { n: number }).n);
      assert.equal(afterCount, beforeCount, 'journal changeset must roll back atomically when receipt insert fails (#22)');
      assert.ok(
        capturedFailToolOutput.includes('simulated_receipt_failure') || capturedFailToolOutput.includes('error'),
        'receipt persistence failure must surface as tool error (#22)',
      );
      assert.ok(
        !ctx.use('memory').recallTyped({ path: 'workstream/receiptsvc22' }).hits.some(h => h.fact.includes('Atomic receipt failure')),
        'fact must NOT persist when receipt insert fails (#22)',
      );
      pulseDb.exec('DROP TRIGGER abort_receipt_22;');
    } finally {
      pulseDb.close();
    }
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});


test('M5.E2E.11 (Round-4 #5, #9, #10, #20, #23, #24, #27): dual legacy revisions in one introspection batch, deterministic receipt replay after mutations, legacy promotion with new episodes, owner RPC erase/revise, and empty quote rejection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e-r4-'));
  let now = Date.UTC(2026, 11, 28, 3, 0, 0);
  let ctx!: ModuleContext;
  let stage: 'idle' | 'dual_rev' | 'conflict_base' | 'conflict_new' | 'empty_quote_tool' = 'idle';
  let sawDualRevIntrospection = false;
  let sawLegacyPromoWithEpisode = false;
  let capturedConflictOut = '';
  let capturedEmptyQuoteOut = '';

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string }[] };
      const r = parsed.untrustedTurns.at(-1)!;
      if (stage === 'dual_rev') {
        sawDualRevIntrospection = true;
        // #5: Submit TWO valid owner-evidenced supersessions of separately migrated global procedures in ONE introspection batch!
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Owner updated two global procedures.',
              appraisal: null,
              episodes: [],
              facts: [
                {
                  op: 'supersede',
                  target: 'proc-r4-5a',
                  kind: 'procedure',
                  source: 'told',
                  title: 'Rule5A',
                  content: 'Always run dualrev5a-updated lint checks before opening pull requests.',
                  whenToRecall: 'formatting',
                  confidence: 3,
                  triggers: ['dualrev5a'],
                  links: [],
                  evidence: [{ requestId: r.requestId, role: 'owner', text: 'Update Rule5A to dualrev5a-updated' }],
                },
                {
                  op: 'supersede',
                  target: 'proc-r4-5b',
                  kind: 'procedure',
                  source: 'told',
                  title: 'Rule5B',
                  content: 'Always format dualrev5b-updated database queries in uppercase.',
                  whenToRecall: 'linting',
                  confidence: 3,
                  triggers: ['dualrev5b'],
                  links: [],
                  evidence: [{ requestId: r.requestId, role: 'owner', text: 'Update Rule5B to dualrev5b-updated' }],
                },
              ],
              stances: [{ requestId: r.requestId, op: 'none' }],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
              curiosities: [],
              used: [],
              typedFacts: [],
            }),
          ),
        );
        return;
      }
      response.end(
        streamed(
          JSON.stringify({
            scene: 'Normal turn.',
            appraisal: null,
            episodes: [],
            facts: [],
            stances: [{ requestId: r.requestId, op: 'none' }],
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
            typedFacts: [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('merges, expirations, summaries, promotions')) {
      sawLegacyPromoWithEpisode = true;
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { legacyNodes?: { id: string; title: string }[] };
      const target = parsed.legacyNodes?.find(n => n.title === 'ZephyrCorp');
      response.end(
        streamed(
          JSON.stringify({
            merges: [],
            expirations: [],
            summaries: [],
            promotions: target
              ? [
                  {
                    legacyNodeId: target.id,
                    type: 'world',
                    fact: 'ZephyrCorp deploys on CloudRun regions.',
                    meta: { kind: 'organization', name: 'ZephyrCorp' },
                  },
                ]
              : [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('reflections')) {
      response.end(streamed(JSON.stringify({ reflections: [] })));
      return;
    }
    if (sys.includes('verdicts')) {
      response.end(streamed(JSON.stringify({ verdicts: [] })));
      return;
    }
    if (sys.includes('presence')) {
      response.end(streamed('Quiet reflection.'));
      return;
    }

    const last = body.messages.at(-1);
    if (last?.role === 'tool') {
      const txt = lastToolResultText(body);
      if (stage === 'conflict_new') capturedConflictOut = txt;
      if (stage === 'empty_quote_tool') capturedEmptyQuoteOut = txt;
      response.end(streamed('Done.'));
      return;
    }
    if (stage === 'conflict_base') {
      response.end(
        toolCalls({
          
            id: 'call-r4-20-base',
            name: 'memory_write',
            arguments: {
              type: 'workstream',
              fact: 'ReplaySvc20 runs on port 8080.',
              meta: { name: 'ReplaySvc20' },
            },
        }),
      );
      return;
    }
    if (stage === 'conflict_new') {
      response.end(
        toolCalls({
          
            id: 'call-r4-20-new',
            name: 'memory_write',
            arguments: {
              type: 'workstream',
              fact: 'ReplaySvc20 runs on port 9090.',
              meta: { path: 'workstream/replaysvc20' },
            },
        }),
      );
      return;
    }
    if (stage === 'empty_quote_tool') {
      response.end(
        toolCalls({
          
            id: 'call-r4-27-empty',
            name: 'memory_write',
            arguments: {
              type: 'workstream',
              fact: 'Tool empty quote must fail.',
              meta: { name: 'EmptyQuoteTool27', quote: '' },
            },
        }),
      );
      return;
    }
    response.end(streamed('Acknowledged.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-e2e-r4',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();

    // #23: Seed an eligible legacy concept AND a new episode in the SAME night -> sleep MUST STILL run typed promotion!
    const seedTs = now - 60_000;
    const seed23Res = await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r4-23-concept-and-episode',
      ops: [
        memoryOp('nodes', nodeRow('legacy-concept-r4-23', {
          kind: 'concept',
          source: 'observed',
          title: 'ZephyrCorp',
          content: 'ZephyrCorp deploys on CloudRun regions.',
          when_to_recall: 'infra',
          confidence: 0.9,
          created_at: seedTs,
          valid_from: seedTs,
        })),
        memoryOp('evidence', {
          node_id: 'legacy-concept-r4-23',
          conversation_id: 'c-r4-23',
          request_id: 'r-23-c',
          role: 'owner',
          quote: 'ZephyrCorp deploys on CloudRun regions.',
          start: 0,
          end: 37,
        }),
        memoryOp('nodes', nodeRow('ep-r4-23', {
          kind: 'episode',
          source: 'observed',
          title: 'NightEpisode',
          content: 'Discussed Fly.io deployment today.',
          when_to_recall: 'today',
          salience: 0.7,
          created_at: seedTs,
          valid_from: seedTs,
        })),
        memoryOp('evidence', {
          node_id: 'ep-r4-23',
          conversation_id: 'c-r4-23',
          request_id: 'r-23-e',
          role: 'owner',
          quote: 'Discussed Fly.io deployment today.',
          start: 0,
          end: 34,
        }),
      ],
    });
    assert.equal(seed23Res.rejected.length, 0);
    now += 3_600_000;
    await core.pulse.sleep({});
    await ctx.use('pulse').drainDue();
    assert.equal(sawLegacyPromoWithEpisode, true, 'typed sleep promotion pass must run even when new episodes are present (#23)');
    assert.ok(
      ctx.use('memory').recallTyped({ path: 'world/organization/zephyrcorp' }).hits.some(h => h.fact.includes('CloudRun')),
      'legacy concept must be promoted despite presence of new episodes (#23)',
    );

    // #5: Seed two migrated global procedures and supersede BOTH in ONE introspection batch!
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r4-5-procs',
      ops: [
        memoryOp('nodes', nodeRow('proc-r4-5a', {
          kind: 'procedure',
          source: 'told',
          title: 'Rule5A',
          content: 'Always run dualrev5a-old lint checks before opening pull requests.',
          scope: null,
          created_at: now,
          valid_from: now,
        })),
        memoryOp('nodes', nodeRow('proc-r4-5b', {
          kind: 'procedure',
          source: 'told',
          title: 'Rule5B',
          content: 'Always format dualrev5b-old database queries in uppercase.',
          scope: null,
          created_at: now,
          valid_from: now,
        })),
        memoryOp('evidence', {
          node_id: 'proc-r4-5a',
          conversation_id: 'c-r4-5-old',
          request_id: 'r-5-old-a',
          role: 'owner',
          quote: 'Always run dualrev5a-old lint checks before opening pull requests.',
          start: 0,
          end: 31,
        }),
        memoryOp('evidence', {
          node_id: 'proc-r4-5b',
          conversation_id: 'c-r4-5-old',
          request_id: 'r-5-old-b',
          role: 'owner',
          quote: 'Always format dualrev5b-old database queries in uppercase.',
          start: 0,
          end: 31,
        }),
      ],
    });
    const mig5Ops = ctx.use('memory').planLegacyMigration(null, now + 10);
    assert.equal(
      (await ctx.use('pulse').commit({ origin: 'owner', kind: 'owner_revise', summary: 'mig-r4-5', ops: mig5Ops })).rejected.length,
      0,
    );
    const convId = await core.root();
    stage = 'dual_rev';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Update Rule5A to dualrev5a-updated and Update Rule5B to dualrev5b-updated.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();
    stage = 'idle';
    assert.equal(sawDualRevIntrospection, true, 'dual revision introspection must execute (#5)');
    const beh5 = ctx.use('memory').recallTyped({ path: 'behavior/rules' }).hits.map(h => h.fact);
    assert.ok(!beh5.some(f => f.includes('dualrev5a-old')), 'first old typed fact must be invalidated (#5)');
    assert.ok(!beh5.some(f => f.includes('dualrev5b-old')), 'second old typed fact must be invalidated (#5)');
    assert.ok(beh5.some(f => f.includes('dualrev5a-updated')), 'first typed replacement must survive (#5)');
    assert.ok(beh5.some(f => f.includes('dualrev5b-updated')), 'second typed replacement must ALSO survive without duplicate_object loss (#5)');

    // #9 & #24 via owner RPC:
    // #24: Owner RPC memory.revise on an evidence-free migrated legacy procedure MUST succeed!
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r4-24-rpc',
      ops: [
        memoryOp('nodes', nodeRow('proc-r4-24-rpc', {
          kind: 'procedure',
          source: 'told',
          title: 'RpcEvFree24',
          content: 'Always run rpcevfree24-old.',
          scope: null,
          created_at: now,
          valid_from: now,
        })),
      ],
    });
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'mig-r4-24-rpc',
      ops: ctx.use('memory').planLegacyMigration(null, now + 20),
    });
    const rev24Rpc = await core.memory.revise({
      id: 'proc-r4-24-rpc',
      content: 'Always run rpcevfree24-new.',
    });
    assert.ok(rev24Rpc.nodeId, 'owner RPC revise on evidence-free migrated procedure must succeed (#24)');
    assert.ok(
      ctx.use('memory').recallTyped({ path: 'behavior/rules' }).hits.some(h => h.fact.includes('rpcevfree24-new')),
      'revised evidence-free procedure must project active typed rule (#24)',
    );

    // #9: Owner RPC memory.forget on a legacy node with an email trigger MUST delete BOTH trigger and node!
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r4-9-rpc',
      ops: [
        memoryOp('nodes', nodeRow('proc-r4-9-rpc', {
          kind: 'procedure',
          source: 'told',
          title: 'EmailTrig9',
          content: 'Notify ops@example.com on failure.',
          scope: null,
          created_at: now,
          valid_from: now,
        })),
        memoryOp('triggers', { term: 'ops@example.com', node_id: 'proc-r4-9-rpc' }),
      ],
    });
    const fg9Rpc = await core.memory.forget({ id: 'proc-r4-9-rpc' });
    assert.ok(fg9Rpc.changesetId);
    const memDb9 = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'), { readOnly: true });
    try {
      assert.equal(memDb9.prepare('SELECT 1 FROM nodes WHERE id=?').get('proc-r4-9-rpc'), undefined, 'node must be erased via owner RPC (#9)');
      assert.equal(memDb9.prepare('SELECT 1 FROM triggers WHERE node_id=?').get('proc-r4-9-rpc'), undefined, 'email trigger must be erased via owner RPC (#9)');
    } finally {
      memDb9.close();
    }

    // #27: Explicit empty quote `quote: ""` MUST be rejected on BOTH owner RPC AND memory_write tool!
    const emptyRpc = await core.memory.writeFact({
      type: 'workstream',
      fact: 'RPC empty quote must reject.',
      meta: { name: 'EmptyQuoteRpc27', quote: '' },
    });
    assert.equal(emptyRpc.action, 'rejected', 'owner RPC writeFact with quote:"" must reject (#27)');
    stage = 'empty_quote_tool';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Try tool empty quote.',
    });
    await settled(core, convId);
    stage = 'idle';
    const emptyToolParsed = JSON.parse(capturedEmptyQuoteOut) as { action: string; reason?: string };
    assert.equal(emptyToolParsed.action, 'rejected', 'memory_write tool with quote:"" must reject (#27)');
    assert.equal(emptyToolParsed.reason, 'quote_not_exact', 'memory_write tool empty quote must report quote_not_exact (#27)');

    // #20: Missing-receipt reconstruction MUST deterministically return the exact original `conflictHint`
    // EVEN AFTER the original conflicting fact is forgotten AND >100 newer facts are written!
    stage = 'conflict_base';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Record ReplaySvc20 port 8080.',
    });
    await settled(core, convId);
    stage = 'conflict_new';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: randomUUID(),
      message: 'Record ReplaySvc20 port 9090.',
    });
    await settled(core, convId);
    stage = 'idle';
    const origParsed = JSON.parse(capturedConflictOut) as {
      changesetId: string;
      action: string;
      conflictHint?: { existingFactId: string; existingFact: string; factDate: string };
    };
    assert.equal(origParsed.action, 'written');
    assert.ok(origParsed.conflictHint, 'initial write must emit conflictHint');
    assert.equal(origParsed.conflictHint.existingFact, 'ReplaySvc20 runs on port 8080.');

    // Now forget the original conflicting fact AND write 105 newer facts on the same record!
    await core.memory.forgetFact({
      type: 'workstream',
      fact: 'ReplaySvc20 runs on port 8080.',
      meta: { path: 'workstream/replaysvc20' },
    });
    for (let i = 0; i < 105; i++) {
      now += 100;
      await core.memory.writeFact({
        type: 'workstream',
        fact: `ReplaySvc20 extra metric entry ${i} is enabled.`,
        meta: { path: 'workstream/replaysvc20' },
      });
    }
    // Delete the cached tool receipt and replay the exact same memory_write tool call!
    const pulseDb20 = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const receiptRow = pulseDb20
        .prepare("SELECT summary FROM tool_receipts WHERE summary LIKE 'memory_write %:call-r4-20-new'")
        .get() as { summary: string } | undefined;
      assert.ok(receiptRow, 'tool receipt must exist before simulated loss');
      const taskId = Number(receiptRow.summary.slice('memory_write '.length).split(':')[0]);
      pulseDb20.prepare('DELETE FROM tool_receipts WHERE summary=?').run(receiptRow.summary);

      const convApi20 = ctx.use('conversations');
      const origActive20 = convApi20.activeTurnOf;
      (convApi20 as unknown as { activeTurnOf: typeof origActive20 }).activeTurnOf = async () => ({
        rootConversationId: convId,
        rootRequestId: 'replay-req-r4-20',
        origin: 'owner',
      });
      const writeTool = ctx.tool('memory_write')!;
      let replayed: Awaited<ReturnType<typeof writeTool.execute>>;
      try {
        replayed = await writeTool.execute(
          {
            type: 'workstream',
            fact: 'ReplaySvc20 runs on port 9090.',
            meta: { path: 'workstream/replaysvc20' },
          },
          {
            conversationId: convId,
            taskId,
            callId: 'call-r4-20-new',
          } as never,
          { abortSignal: new AbortController().signal } as never,
        );
      } finally {
        (convApi20 as unknown as { activeTurnOf: typeof origActive20 }).activeTurnOf = origActive20;
      }
      const replayedText = (replayed.output![0] as { text: string }).text;
      const replayedParsed = JSON.parse(replayedText) as {
        changesetId: string;
        action: string;
        conflictHint?: { existingFactId: string; existingFact: string; factDate: string };
      };
      assert.equal(replayedParsed.changesetId, origParsed.changesetId);
      assert.deepEqual(
        replayedParsed.conflictHint,
        origParsed.conflictHint,
        'missing-receipt reconstruction must deterministically restore exact original conflictHint after forgets and >100 subsequent writes (#20)',
      );
    } finally {
      pulseDb20.close();
    }
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('M5.E2E.12 (Round-5 #13, #16, #17, #26, #27): erase-mode rewind of atomic legacy supersession, zero-leak hard forget, truncated standing-order prompt fallback, unredacted duplicate receipt replay, and literal within filter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-m5-e2e12-'));
  let now = Date.parse('2026-12-28T10:00:00.000Z');
  let ctx!: ModuleContext;
  let stage: 'idle' | 'sup_r13' | 'forget_conv_16' | 'redacted_seed_26' | 'unredacted_dup_26' | 'prompt_17' = 'idle';
  let capturedDup26Out = '';
  let capturedPrompt17 = '';

  const model = await gateway((body, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const sys = systemPromptOf(body);
    if (sys.includes('I review a settled batch of my conversation')) {
      const userMsg = String(body.messages.at(-1)?.content ?? '');
      const parsed = JSON.parse(userMsg) as { untrustedTurns: { requestId: string; owner: string }[] };
      const r = parsed.untrustedTurns.at(-1)!;
      if (stage === 'sup_r13') {
        response.end(
          streamed(
            JSON.stringify({
              scene: 'Owner updated Rule13.',
              appraisal: null,
              episodes: [],
              facts: [
                {
                  op: 'supersede',
                  target: 'proc-r5-13',
                  kind: 'procedure',
                  source: 'told',
                  title: 'Rule13',
                  content: 'Always run rewind13-updated checks before release.',
                  whenToRecall: 'release checks',
                  confidence: 3,
                  triggers: ['rewind13'],
                  links: [],
                  evidence: [{ requestId: r.requestId, role: 'owner', text: 'Update Rule13 to rewind13-updated checks before release.' }],
                },
              ],
              stances: [{ requestId: r.requestId, op: 'none' }],
              expectations: [],
              settled: [],
              ownerState: null,
              concerns: [],
              curiosities: [],
              used: [],
              typedFacts: [],
            }),
          ),
        );
        return;
      }
      response.end(
        streamed(
          JSON.stringify({
            scene: 'Idle.',
            appraisal: null,
            episodes: [],
            facts: [],
            stances: [{ requestId: r.requestId, op: 'none' }],
            expectations: [],
            settled: [],
            ownerState: null,
            concerns: [],
            curiosities: [],
            used: [],
            typedFacts: [],
          }),
        ),
      );
      return;
    }
    if (sys.includes('presence') || sys.includes('curiosity') || sys.includes('verdicts')) {
      response.end(streamed(JSON.stringify({ concerns: [], curiosity: null, presence: null })));
      return;
    }
    if (stage === 'prompt_17') {
      capturedPrompt17 = sys;
      response.end(streamed('Prompt captured.'));
      return;
    }
    if (stage === 'redacted_seed_26') {
      if (body.messages.at(-1)?.role !== 'tool') {
        response.end(
          toolCalls({
              id: 'call-r5-26-redacted',
              name: 'memory_write',
              arguments: {
                type: 'workstream',
                fact: 'Reach ops desk at desk26@example.com for urgent release escalation on Fridays.',
                meta: { name: 'DeskR526' },
              },
            }),
        );
        return;
      }
      response.end(streamed('Seeded redacted fact.'));
      return;
    }
    if (stage === 'unredacted_dup_26') {
      if (body.messages.at(-1)?.role !== 'tool') {
        response.end(
          toolCalls({
              id: 'call-r5-26-unredacted',
              name: 'memory_write',
              arguments: {
                type: 'workstream',
                fact: 'Reach ops desk at saved elsewhere for urgent release escalation.',
                meta: { path: 'workstream/deskr526' },
              },
            }),
        );
        return;
      }
      capturedDup26Out = lastToolResultText(body);
      response.end(streamed('Merged unredacted duplicate.'));
      return;
    }
    response.end(streamed('Acknowledged.'));
  });

  const core = await openCore(root, {
    env: model.env(),
    now: () => now,
    extra: [
      defineModule(c => ({
        name: 'fixture-m5-e2e12',
        start() {
          ctx = c;
        },
      })),
    ],
  });

  try {
    await ctx.use('pulse').whenReady();
    const convId = await core.root();

    // #13: Atomic legacy supersession group MUST compensate cleanly under erase-mode rewind (NO atomic_group_partial)!
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r5-13',
      ops: [
        memoryOp(
          'nodes',
          nodeRow('proc-r5-13', {
            kind: 'procedure',
            source: 'told',
            title: 'Rule13',
            content: 'Always run rewind13-original checks before release.',
            scope: null,
            created_at: now,
            valid_from: now,
          }),
        ),
        memoryOp('evidence', {
          node_id: 'proc-r5-13',
          conversation_id: 'c-r5-13-old',
          request_id: 'r-13-old',
          role: 'owner',
          quote: 'Always run rewind13-original checks before release.',
          start: 0,
          end: 30,
        }),
      ],
    });
    const mig13 = ctx.use('memory').planLegacyMigration(null, now + 5);
    assert.equal(
      (await ctx.use('pulse').commit({ origin: 'owner', kind: 'owner_revise', summary: 'mig-r5-13', ops: mig13 })).rejected.length,
      0,
    );
    const req13 = randomUUID();
    stage = 'sup_r13';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: convId,
      requestId: req13,
      message: 'Update Rule13 to rewind13-updated checks before release.',
    });
    await settled(core, convId);
    now += 600_000;
    await ctx.use('pulse').drainDue();
    stage = 'idle';

    // Confirm supersession applied to BOTH legacy node and typed behavior fact.
    const beh13Before = ctx.use('memory').recallTyped({ path: 'behavior/rules' }).hits.map(h => h.fact);
    assert.ok(beh13Before.some(f => f.includes('rewind13-updated')), 'updated rule must be active before rewind (#13)');
    assert.ok(!beh13Before.some(f => f.includes('rewind13-original')), 'original rule must be forgotten before rewind (#13)');

    // Execute real erase-mode rewind on the superseding turn!
    const preview13 = await core.rewind.preview({ conversationId: convId, requestId: req13 });
    await core.rewind.apply({
      operationId: randomUUID(),
      conversationId: convId,
      requestId: req13,
      previewToken: preview13.previewToken,
      mode: 'conversation_only',
      eraseMind: true,
    });

    const memDb13 = new DatabaseSync(join(root, 'data/modules/memory/memory.sqlite'));
    const pulseDb13 = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const origNode13 = memDb13.prepare("SELECT status, superseded_by FROM nodes WHERE id='proc-r5-13'").get() as {
        status: string;
        superseded_by: string | null;
      };
      assert.equal(origNode13.status, 'active', 'erase-mode rewind must restore superseded legacy node to active (#13)');
      assert.equal(origNode13.superseded_by, null, 'restored legacy node must have superseded_by=NULL (#13)');

      const beh13After = ctx.use('memory').recallTyped({ path: 'behavior/rules' }).hits.map(h => h.fact);
      assert.ok(beh13After.some(f => f.includes('rewind13-original')), 'erase-mode rewind must restore original typed rule (#13)');
      assert.ok(!beh13After.some(f => f.includes('rewind13-updated')), 'rewound replacement typed rule must be removed (#13)');

      const rewindReverts = pulseDb13
        .prepare("SELECT rejected FROM changesets WHERE kind='rewind_revert'")
        .all() as { rejected: string }[];
      assert.ok(
        rewindReverts.every(r => !r.rejected.includes('atomic_group_partial')),
        'erase-mode rewind must NOT skip atomic legacy_supersede group ops with atomic_group_partial (#13)',
      );
    } finally {
      memDb13.close();
      pulseDb13.close();
    }

    // #16: Hard forgetting an injected memory MUST NOT serialize an unrelated private owner credential from the same conversation turn into Pulse!
    const conv16 = await core.root();
    const privateOwnerSecret16 = 'ghp_UnrelatedOwnerMsgSecret1234567890ab';
    const injectedNode16 = 'node-r5-16-inj';
    await ctx.use('pulse').commit({
      origin: 'owner',
      kind: 'owner_revise',
      summary: 'seed-r5-16',
      ops: [
        memoryOp(
          'nodes',
          nodeRow(injectedNode16, {
            kind: 'concept',
            source: 'told',
            title: 'Orchard16',
            content: 'Orchard16 grows honeycrisp apples.',
            when_to_recall: 'orchard16 apples',
            created_at: now,
            valid_from: now,
          }),
        ),
        memoryOp('triggers', { term: 'orchard16', node_id: injectedNode16 }),
      ],
    });
    stage = 'forget_conv_16';
    const req16 = randomUUID();
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: conv16,
      requestId: req16,
      message: `Tell me about orchard16 and keep ${privateOwnerSecret16} out of memory.`,
    });
    await settled(core, conv16);
    stage = 'idle';

    // Hard-forget the injected node!
    await core.memory.forget({ id: injectedNode16 });

    const pulseDb16 = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const allChangesets16 = pulseDb16.prepare('SELECT ops FROM changesets').all() as { ops: string }[];
      for (const cs of allChangesets16) {
        assert.ok(
          !cs.ops.includes(privateOwnerSecret16),
          'hard forgetting must NEVER copy unrelated private owner message credentials into Pulse changesets.ops (#16)',
        );
      }
      const allEdits16 = pulseDb16.prepare('SELECT messages FROM context_edits').all() as { messages: string }[];
      for (const ed of allEdits16) {
        assert.ok(
          !ed.messages.includes(privateOwnerSecret16),
          'context_edits.messages must NEVER store raw user conversation messages (#16)',
        );
      }
    } finally {
      pulseDb16.close();
    }

    // #17: Oversized standing order (>1000-char boundaries) MUST preserve middle constraint in system prompt via fallback section!
    const midConstraint17 = 'MIDDLE_BOUNDARY_INVARIANT_NEVER_DROP_17';
    const hugeBoundaries17 = `${'Prefix safety clause. '.repeat(35)}${midConstraint17}. ${'Suffix safety clause. '.repeat(35)}`;
    await ctx.use('automations').upsertStandingOrder({
      id: 'so-r5-17-huge',
      title: 'LongTitle17_'.repeat(15),
      scope: 'repo/payments-core-17',
      instructions: 'Inspect every transfer carefully.',
      boundaries: hugeBoundaries17,
      enabled: true,
    });
    stage = 'prompt_17';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: conv16,
      requestId: randomUUID(),
      message: 'Check standing order prompt constraints.',
    });
    await settled(core, conv16);
    stage = 'idle';
    assert.ok(capturedPrompt17.includes('[repo/payments-core-17]'), 'system prompt must preserve operational scope (#17)');
    assert.ok(capturedPrompt17.includes(midConstraint17), 'system prompt must preserve full middle boundary clause even when boundaries exceed 1000 chars (#17)');

    // #26: Missing-receipt reconstruction MUST NOT fabricate `redacted: true` for an unredacted weaker duplicate merged into a redacted fact!
    stage = 'redacted_seed_26';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: conv16,
      requestId: randomUUID(),
      message: 'Save ops desk email for Friday escalation.',
    });
    await settled(core, conv16);

    stage = 'unredacted_dup_26';
    await core.conversations.submit({
      schemaVersion: 1,
      conversationId: conv16,
      requestId: randomUUID(),
      message: 'Confirm ops desk escalation rule.',
    });
    await settled(core, conv16);
    stage = 'idle';

    const origDup26 = JSON.parse(capturedDup26Out) as { changesetId: string; action: string; redacted?: boolean };
    assert.equal(origDup26.action, 'dedup_near_merged');
    assert.equal(origDup26.redacted, undefined, 'original unredacted duplicate must NOT be flagged redacted (#26)');

    const pulseDb26 = new DatabaseSync(join(root, 'data/modules/pulse/pulse.sqlite'));
    try {
      const receiptRow26 = pulseDb26
        .prepare("SELECT summary FROM tool_receipts WHERE summary LIKE 'memory_write %:call-r5-26-unredacted'")
        .get() as { summary: string } | undefined;
      assert.ok(receiptRow26, 'receipt for unredacted duplicate must exist before simulated loss (#26)');
      const taskId26 = Number(receiptRow26.summary.slice('memory_write '.length).split(':')[0]);
      pulseDb26.prepare('DELETE FROM tool_receipts WHERE summary=?').run(receiptRow26.summary);

      const convApi26 = ctx.use('conversations');
      const origActive26 = convApi26.activeTurnOf;
      (convApi26 as unknown as { activeTurnOf: typeof origActive26 }).activeTurnOf = async () => ({
        rootConversationId: conv16,
        rootRequestId: 'replay-req-r5-26',
        origin: 'owner',
      });
      const writeTool26 = ctx.tool('memory_write')!;
      let replayed26: Awaited<ReturnType<typeof writeTool26.execute>>;
      try {
        replayed26 = await writeTool26.execute(
          {
            type: 'workstream',
            fact: 'Reach ops desk at saved elsewhere for urgent release escalation.',
            meta: { path: 'workstream/deskr526' },
          },
          { conversationId: conv16, taskId: taskId26, callId: 'call-r5-26-unredacted' } as never,
          { abortSignal: new AbortController().signal } as never,
        );
      } finally {
        (convApi26 as unknown as { activeTurnOf: typeof origActive26 }).activeTurnOf = origActive26;
      }
      const replayedParsed26 = JSON.parse((replayed26.output![0] as { text: string }).text) as {
        changesetId: string;
        action: string;
        redacted?: boolean;
      };
      assert.equal(replayedParsed26.changesetId, origDup26.changesetId);
      assert.equal(replayedParsed26.redacted, undefined, 'reconstructed replay of unredacted duplicate must NOT fabricate redacted: true (#26)');
    } finally {
      pulseDb26.close();
    }

    // #27: Owner RPC `memory.records({ within })` MUST treat `%` and `_` literally!
    await core.memory.writeFact({
      type: 'world',
      fact: 'WildcardRpc27 lives in Osaka.',
      meta: { kind: 'person', name: 'WildcardRpc27' },
    });
    const wildPct = await core.memory.records({ within: 'world/%' });
    assert.equal(wildPct.records.length, 0, 'RPC memory.records with within="world/%" must NOT match world/person/* (#27)');
    const wildUnder = await core.memory.records({ within: 'world/______' });
    assert.equal(wildUnder.records.length, 0, 'RPC memory.records with within="world/______" must NOT match world/person/* (#27)');
    const exactPref = await core.memory.records({ within: 'world/person' });
    assert.ok(exactPref.records.some(r => r.path === 'world/person/wildcardrpc27'), 'literal within="world/person" must match (#27)');
  } finally {
    await core.close();
    await model.close();
    await rm(root, { recursive: true, force: true });
  }
});
