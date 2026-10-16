import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Harness, ToolTask, createRegistry, defineExtension, hook } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { DEFAULT_EXECUTION_BUDGET, TaskSummarySchema } from '@wivyn/contracts';
import type { TaskSummary } from '@wivyn/contracts';
import { providerFromEnvironment } from '../provider.js';
import { createRoutineService } from './service.js';
import type { RoutineService } from './service.js';
import { createRoutineExtension } from './extension.js';
import { RoutineError } from './storage.js';
for (const recover of [false, true]) test(`actual native proposal tool only; owner confirms; safe replay converges (recover=${recover})`, { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wivyn-routine-tool-')); const origin = randomUUID(); let service: RoutineService; let h: Harness; let native: number | undefined; let failure: unknown;
  let clock = '2026-10-16T08:00:00.000Z';
  let admitted: { occurrenceId: string; summary: TaskSummary } | null = null;
  let proposalCalls = 0; let releaseHold: (() => void) | undefined; let reached!: () => void;
  const held = new Promise<void>(resolve => { reached = resolve; });
  const args = { title: 'Synthetic schedule', content: 'Read synthetic fixtures', schedule: { kind: 'daily', time: '09:00', zone: 'UTC' }, capabilities: [], budget: DEFAULT_EXECUTION_BUDGET };
  const calls = [{ name: 'propose_routine', args }, { name: 'routine_confirm', args: { approve: true } }, { name: 'routine_resume', args: {} }, { name: 'propose_routine', args: { ...args, confirm: true } }];
  const server = createServer(async (req, res) => {
    try {
      let body = ''; for await (const c of req) body += c; const input = JSON.parse(body);
      assert.deepEqual(input.tools.map((t: { function: { name: string } }) => t.function.name), ['propose_routine']);
      const results = input.messages.filter((m: { role: string }) => m.role === 'tool');
      if (results.length) { assert.equal(results.length, 4); assert.match(JSON.stringify(results), /pending/); assert.match(JSON.stringify(results), /not available/); }
      const delta = results.length ? { role: 'assistant', content: 'Awaiting your confirmation.' } : { role: 'assistant', tool_calls: calls.map((c, i) => ({ index: i, id: `call_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
      const chunk = (d: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', created: 1, model: 'offline', choices: [{ index: 0, delta: d, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(chunk(delta, null) + chunk({}, results.length ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
    } catch (e) { failure = e; res.writeHead(500); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); assert.ok(address && typeof address !== 'string');
  const provider = providerFromEnvironment({ WIVYN_MODEL_ENABLED: '1', WIVYN_MODEL_ID: 'offline', WIVYN_MODEL_API_KEY: 'synthetic', WIVYN_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1` });
  const open = async (hold: boolean) => {
    const registry = createRegistry();
    registry.install(createRoutineExtension({ async propose(input) { proposalCalls++; return service.propose(input); } }, async id => { if (id !== native) throw new RoutineError('not_found'); return origin; }));
    if (hold) registry.install(defineExtension({ name: 'test.routine.hold', hooks: [hook(ToolTask, { afterTool: async (call, _result, _api, ctx) => {
      if (call.name === 'propose_routine' && !releaseHold) { reached(); await new Promise<void>((resolve, reject) => { releaseHold = resolve; ctx.abortSignal!.addEventListener('abort', () => reject(new Error('synthetic shutdown')), { once: true }); }); } return undefined;
    } })] }));
    h = await Harness.open(await openNodeSqliteStorage(join(dir, 'db.sqlite')), { registry, models: provider.models, onReport() {} }, context);
    service = createRoutineService({ harness: h, coordinate: fn => fn(), tasks: {
      capacity: async () => ({ free: 4 }), reconcile: async id => admitted?.occurrenceId === id ? admitted.summary : null,
      reserve: async input => {
        const summary = await h.commit(async tx => {
          await service.verifyAndBind(tx, input); await tx.createConversation({ ownership: { kind: 'ownerless' } });
          return TaskSummarySchema.parse({ taskId: input.input.taskId, conversationId: input.input.conversationId, requestId: input.input.requestId,
            preview: input.input.content, status: 'queued', cancelRequested: false, reason: 'none', resultId: null, archived: false,
            attentionClosedAt: null, retryOf: null, createdAt: clock, settledAt: null, execution: null });
        }, context);
        admitted = { occurrenceId: input.occurrence.occurrenceId, summary }; return summary;
      },
    },
      ceiling: async (_tx, p) => { if (p.conversationId !== origin) throw new RoutineError('not_found'); return { tools: [], identities: [] }; } }, { now: () => clock });
  };
  t.after(async () => { releaseHold?.(); await h?.close(context); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }); });
  await open(recover); let conversation = await h!.root(context); native = conversation.id;
  await conversation.configure({ model: provider.model! }, context); await conversation.submit({ type: 'input', content: 'Propose a synthetic schedule', requestId: randomUUID() }, context);
  if (recover) {
    await held;
    // Persisted proposal, uncommitted ToolTask result: close aborts the wrapper; safe recovery calls propose again with the same native task identity.
    await h!.close(context);
    await open(false); conversation = (await h!.conversation(native as typeof conversation.id, context))!;
    await conversation.configure({ model: provider.model! }, context); h!.resume();
  }
  await conversation.waitForIdle(context); if (failure) throw failure;
  const page = await service!.pendingProposals({ limit: 16 }); assert.equal(page.items.length, 1); assert.equal(proposalCalls, recover ? 2 : 1, 'safe recovery reuses the proposal UUID derived from the native ToolTask');
  assert.deepEqual(await service!.routines({ limit: 16 }), { items: [], next: null });
  const p = (await service!.proposal(page.items[0]!.proposalId))!.proposal;
  await service!.reconcile('2026-10-16T09:00:00.000Z'); assert.equal(admitted, null);
  const r = await service!.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 }); assert.equal(r.status, 'active');
  clock = '2026-10-16T09:00:00.000Z'; await service!.reconcile(clock);
  const occurrences = await service!.occurrences({ routineId: r.routineId, limit: 16 });
  assert.equal(occurrences.items.length, 1); assert.equal(occurrences.items[0]!.status, 'admitted'); assert.ok(admitted);
  await service!.reconcile(clock); assert.equal((await service!.occurrences({ routineId: r.routineId, limit: 16 })).items.length, 1);
});
