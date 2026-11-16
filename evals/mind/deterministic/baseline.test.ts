import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defineModule, type ModuleContext } from '../../../apps/core/src/runtime/module.js';
import { offlineModelsWithMind } from '../../../apps/core/src/testing/mind-replies.js';
import type { ModelsApi } from '../../../apps/core/src/modules/models/index.js';
import { openCore } from '../../../apps/core/src/testing/core.js';
import { MindClock, ScriptedOwner } from '../owner.js';
import { replayModel } from '../model.js';

test('scripted owner advances three days and drains due work while the real prompt keeps its prefix between date changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-script-'));
  const clock = new MindClock();
  const model = await replayModel({ offline: ['First.', 'Second.', 'Third.', 'Other window.'] }, { emptyMind: true });
  let now!: () => number, context!: ModuleContext;
  const core = await openCore(root, { env: model.env(), now: clock.now, extra: [defineModule(ctx => { now = ctx.now; context = ctx; return { name: 'mind-eval-clock' }; })] });
  let deadline: number | undefined = clock.now() + 3 * 86_400_000;
  let drained = 0;
  const owner = new ScriptedOwner(core, clock, [{
    async drainDue() {
      if (deadline === undefined || now() < deadline) return 0;
      deadline = undefined; drained++;
      // A real timer can run this side completion after the date jump; it must not consume a foreground reply.
      await context.use('pulse').drainDue();
      return 1;
    },
  }]);
  try {
    await core.models.save(offlineModelsWithMind(model.port));
    await owner.run([
      { action: 'new', window: 'A' },
      { action: 'say', text: 'First turn.' },
      { action: 'advance', milliseconds: 3 * 86_400_000 },
      { action: 'say', text: 'Second turn.' },
      { action: 'say', text: 'Third turn.' },
      { action: 'new', window: 'B' },
      { action: 'say', text: 'A different window.' },
      { action: 'select', window: 'A' },
    ]);
    const foreground = model.requests.filter(request => request.model === 'offline');
    assert.equal(foreground.length, 4);
    assert.ok(model.requests.some(request => request.model === 'mind'), 'the due side completion was exercised');
    const [first, second, third, other] = foreground;
    assert.ok(first && second && third && other);
    assert.equal(drained, 1);
    assert.match(JSON.stringify(first.messages), /Date: 2026-11-14/);
    assert.match(JSON.stringify(second.messages), /Date: 2026-11-17/);
    // Date rollover is the existing intentional prefix invalidation (prefix.test.ts).
    assert.notEqual(JSON.stringify(first.messages[0]), JSON.stringify(second.messages[0]));
    assert.equal(JSON.stringify(third.messages.slice(0, second.messages.length)), JSON.stringify(second.messages));
    assert.equal(JSON.stringify(Object.fromEntries(Object.entries(third).filter(([key]) => key !== 'messages'))), JSON.stringify(Object.fromEntries(Object.entries(second).filter(([key]) => key !== 'messages'))));
    assert.match(JSON.stringify(second.messages), /First turn/);
    assert.doesNotMatch(JSON.stringify(other.messages), /First turn|Second turn|Third turn/);
    assert.equal((await core.conversations.list({})).selectedConversationId, owner.snapshots[0]!.conversationId);
    assert.ok(owner.snapshots.every(snapshot => snapshot.turns.every(turn => turn.status === 'answered')));
    model.assertConsumed();
  } finally { await core.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});

test('scripted model separates the main conversation and models.complete slot JSON replies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wivyn-mind-slots-'));
  const json = { scene: 'A design discussion.', episodes: [], facts: [] };
  const model = await replayModel({ main: ['Conversation reply.'], auxiliary: [{ json }] });
  let complete!: ModelsApi['complete'];
  const core = await openCore(root, { extra: [defineModule(ctx => { complete = request => ctx.use('models').complete(request); return { name: 'mind-eval-model' }; })] });
  try {
    await core.models.save({
      providers: [{ id: 'fixture', name: 'Fixture', baseUrl: `http://127.0.0.1:${model.port}/v1`, enabled: true, apiKey: 'synthetic', models: ['main', 'auxiliary'].map(id => ({ id, contextWindow: 32_768, maxTokens: 4_096, reasoning: false, images: false })) }],
      defaultModel: { provider: 'fixture', modelId: 'main' },
      slots: { title: { provider: 'fixture', modelId: 'auxiliary' } },
      compaction: { enabled: true, thresholdPercent: 85 },
    });
    const owner = new ScriptedOwner(core);
    await owner.run([{ action: 'new', window: 'A' }, { action: 'say', text: 'Discuss a design.' }]);
    const reply = await complete({ slot: 'title', system: 'Return the scripted JSON.', input: '{}', maxTokens: 1_000, timeoutMs: 5_000, signal: new AbortController().signal });
    assert.deepEqual(JSON.parse(reply!), json);
    assert.deepEqual(model.requests.map(request => request.model), ['main', 'auxiliary']);
    model.assertConsumed();
  } finally { await core.close(); await model.close(); await rm(root, { recursive: true, force: true }); }
});
