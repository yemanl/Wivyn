import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import test from 'node:test';
import { TaskCustodyRequestSchema, RunNowCustodyRequestSchema } from '@wivyn/contracts';
import type { TaskConfirmationClient } from '@wivyn/contracts';
import { createConfirmationRecovery } from '../tasks/confirmation-recovery.js';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Evidence = { counts: Record<string, number>; confirmationOperations: Record<string, number>; runNowOperations: Record<string, number> };
function fixture() {
  // Execute the spec-owned observer itself; this is a controlled IPC diagnostic,
  // not a Main/Electron or native execution test.
  const spec = readFileSync(new URL('../../../../../tests/desktop/run-receipt.spec.ts', import.meta.url), 'utf8');
  const start = spec.indexOf('async function observe('), end = spec.indexOf('\nconst evidence =', start);
  assert.ok(start >= 0 && end > start);
  const sandbox = {};
  const observe = runInNewContext(transformSync(spec.slice(start, end), { loader: 'ts' }).code + '\nobserve', sandbox) as (app: { evaluate(callback: (electron: { ipcMain: typeof ipcMain }) => void): void }) => Promise<void>;
  const forwarded: { channel: string; event: unknown; args: unknown[] }[] = [];
  const responses = new Map<string, unknown>(); let refusal: Error | null = null;
  const handlers = new Map<string, Handler>();
  for (const channel of ['run_now_request', 'occurrence_get', 'routine_run_now', 'routine_confirm', 'task_confirmation', 'task_close_attention', 'action_decide', 'action_resume', 'inbox_decide', 'result_reference', 'submit']) {
    handlers.set(`wivyn:${channel}`, (event, ...args) => {
      forwarded.push({ channel, event, args });
      if (refusal) { const error = refusal; refusal = null; throw error; }
      if (channel === 'run_now_request') return responses.get(channel);
      if (channel === 'task_confirmation') {
        const request = TaskCustodyRequestSchema.parse(args[0]);
        return responses.get(request.operation);
      }
      return responses.get(channel);
    });
  }
  const ipcMain = { _invokeHandlers: handlers, removeHandler(channel: string) { assert.ok(handlers.delete(channel)); }, handle(channel: string, callback: Handler) { assert.ok(!handlers.has(channel)); handlers.set(channel, callback); } };
  const event = { owner: 'synthetic owning event' };
  return {
    install: () => observe({ evaluate(callback) { callback({ ipcMain }); } }),
    evidence: () => structuredClone(runInNewContext('globalThis.__receiptEvidence', sandbox)) as Evidence,
    forwarded, responses, event,
    refuse(error: Error) { refusal = error; },
    invoke: (channel: string, ...args: unknown[]) => handlers.get(`wivyn:${channel}`)!(event, ...args),
  };
}
const review = () => ({ conversationId: randomUUID(), taskId: randomUUID(), requestId: randomUUID(), content: 'Exact retained review', capabilities: [], retryOf: null, budget: { modelRequests: 1, toolCalls: 0, durationMs: 1000 } });
const envelope = (operation: string, input: unknown) => TaskCustodyRequestSchema.parse({ schemaVersion: 12, id: randomUUID(), operation, input });

test('receipt navigation observer does not report TaskWorkspace custody discovery/inspection as a mutation', async () => {
  const f = fixture(); await f.install(); const input = review();
  f.responses.set('summaries', [{ conversationId: input.conversationId, taskId: input.taskId, requestId: input.requestId }]);
  f.responses.set('read', input); f.responses.set('reconcile', { input, disposition: 'matched' });
  const invoke = async (operation: string, input: unknown) => f.invoke('task_confirmation', envelope(operation, input));
  const recovery = createConfirmationRecovery({
    summaries: () => invoke('summaries', {}), read: binding => invoke('read', binding), reconcile: input => invoke('reconcile', input),
    retry() { throw new Error('Unexpected admission retry'); }, acknowledge() { throw new Error('Unexpected cleanup'); }, release() { throw new Error('Unexpected release'); },
  } as TaskConfirmationClient);
  // TaskWorkspace calls this production discovery on mount, before any owner decision.
  await recovery.refresh(); assert.equal(recovery.state().ready, true);
  assert.equal(f.evidence().counts.task_confirmation, 0);
  await recovery.inspect({ conversationId: input.conversationId, taskId: input.taskId, requestId: input.requestId });
  assert.equal(recovery.state().phase, 'matched');
  assert.equal(f.evidence().counts.task_confirmation, 0);
  assert.deepEqual(f.evidence().confirmationOperations, { summaries: 1, read: 1, reconcile: 1 });
  assert.deepEqual(f.forwarded.map(call => TaskCustodyRequestSchema.parse(call.args[0]).operation), ['summaries', 'read', 'reconcile']);
});

test('receipt observer still counts every custody mutation and delegates unchanged replies/refusals and other channels', async () => {
  const f = fixture(); await f.install(); const input = review();
  for (const [index, operation] of ['confirm', 'retry', 'acknowledge', 'release'].entries()) {
    const request = envelope(operation, operation === 'acknowledge' ? { input, disposition: 'matched' } : input);
    const answer = { response: operation }; f.responses.set(operation, answer);
    assert.strictEqual(f.invoke('task_confirmation', request), answer);
    const forwarded = f.forwarded.at(-1)!; assert.strictEqual(forwarded.event, f.event); assert.strictEqual(forwarded.args[0], request);
    assert.equal(f.evidence().counts.task_confirmation, index + 1);
    assert.equal(f.evidence().confirmationOperations[operation], 1);
  }
  const error = new Error('Synthetic original handler refusal'); f.refuse(error);
  assert.throws(() => f.invoke('task_confirmation', envelope('confirm', input)), e => e === error);
  assert.equal(f.evidence().counts.task_confirmation, 5);
  for (const channel of ['run_now_request', 'occurrence_get', 'routine_run_now', 'routine_confirm', 'task_close_attention', 'action_decide', 'action_resume', 'inbox_decide', 'result_reference', 'submit']) {
    const answer = { response: channel }; const inspected = review(); const payload = channel === 'run_now_request' ? RunNowCustodyRequestSchema.parse({ schemaVersion: 14, id: randomUUID(), operation: 'release', input: { conversationId: inspected.conversationId, routineId: inspected.taskId, requestId: inspected.requestId, expectedRevision: 1 } }) : { request: channel }; f.responses.set(channel, answer);
    assert.strictEqual(f.invoke(channel, payload), answer); assert.equal(f.evidence().counts[channel], 1);
    assert.strictEqual(f.forwarded.at(-1)!.args[0], payload);
  }
});
