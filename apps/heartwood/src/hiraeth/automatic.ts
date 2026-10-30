import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context, Draft } from '@earendil-works/chord';
import { defineDoc, defineDocFamily, defineExtension, defineTask } from '@earendil-works/pi-durable';
import type { ConversationId, EntryId, EntryRecord, Harness, TaskId, TaskRuntime, Tx } from '@earendil-works/pi-durable';
import { AUTOMATIC_LIMITS, AutomaticCandidateSchema, automaticInputAllowed, normalizeAutomaticInput, validateAutomaticResult } from './automatic-validation.js';
import type { AutomaticBatch } from './automatic-validation.js';
export { AUTOMATIC_LIMITS, createAutomaticInference } from './automatic-validation.js';
export type { AutomaticCandidate, AutomaticEvidence, AutomaticBatch } from './automatic-validation.js';

const integer = z.number().int().nonnegative().safe();
const sourceSchema = z.strictObject({ conversationId: z.uuid(), nativeId: integer });
export type AutomaticConversation = z.infer<typeof sourceSchema>;
const jobSchema = sourceSchema.extend({ requestId: z.uuid(), answerId: integer });
type Job = z.infer<typeof jobSchema>;
const evidenceSchema = z.strictObject({ conversationId: z.uuid(), requestId: z.uuid(), quote: z.string().min(1).max(8_000), evidenceHash: z.string().regex(/^[a-f0-9]{64}$/u) });
const batchSchema = z.array(z.strictObject({ candidate: AutomaticCandidateSchema, evidence: evidenceSchema })).max(3);
const checkpointSchema = z.discriminatedUnion('phase', [
  z.strictObject({ phase: z.literal('resolve') }),
  z.strictObject({ phase: z.literal('extract'), userInput: z.string().max(16_000), attempts: integer.max(2), retryAt: integer }),
  z.strictObject({ phase: z.literal('apply'), batch: batchSchema }),
]);
type Checkpoint = z.infer<typeof checkpointSchema>;
type Result = { status: 'applied' | 'skipped'; count: number };
type Runtime = TaskRuntime<Job, Checkpoint, Result, object>;
const receiptSchema = z.strictObject({ taskId: integer.nullable(), status: z.enum(['reserved', 'applied', 'skipped']) });
export const AutomaticReceipt = defineDocFamily<z.infer<typeof receiptSchema>, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.memory.extract.receipt', version: 1, scope: 'session', family: true,
  initial: () => ({ taskId: null, status: 'reserved' }),
});
const cursorSchema = z.strictObject({ conversationId: z.uuid(), after: integer, answerOffset: integer, initialized: z.boolean() });
export const AutomaticCursor = defineDocFamily<z.infer<typeof cursorSchema>, string>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.memory.extract.cursor', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', family: true,
  initial: conversationId => ({ conversationId, after: 0, answerOffset: 0, initialized: false }),
});
const capacitySchema = z.strictObject({ active: integer.max(AUTOMATIC_LIMITS.active) });
const Capacity = defineDoc<z.infer<typeof capacitySchema>>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.memory.extract.capacity', version: 1, scope: 'session', initial: () => ({ active: 0 }) });
const receiptKey = (job: Pick<Job, 'conversationId' | 'requestId'>) => `${job.conversationId}/${job.requestId}`;
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.parse(value);
  if (!isDeepStrictEqual(parsed, value)) throw new Error('invalid_automatic_state');
  return parsed;
}

export type AutomaticPorts = {
  /** Transaction-only reads. Must verify registered PUBLIC UUID -> native ID. */
  registered(tx: Tx, conversation: AutomaticConversation): Promise<boolean>;
  /** Verify this specific admission belongs to private user chat, never an HTTP/tool/internal admission. */
  privateRequest(tx: Tx, conversation: AutomaticConversation, requestId: string): Promise<boolean>;
  /** Stable, bounded page of public requests answered by this entry, from the Engine admission index.
   * Offset counts matches, not all admissions; no transcript scan. Terminal answer membership is immutable. */
  requestsForAnswer(tx: Tx, conversation: AutomaticConversation, answer: EntryRecord, offset: number): Promise<{ requests: string[]; more: boolean }>;
  /** Transaction-only live policy/capacity/provider permission check; false must fail closed. */
  enabled(tx: Tx): Promise<boolean>;
  infer: ((userInput: string, signal: AbortSignal) => Promise<string>) | undefined;
  /** SAME Engine HTTP first-memory queue as manual creates; wraps only the final native commit, never inference. */
  coordinate<T>(operation: () => Promise<T>): Promise<T>;
  /** Transactional A/C-backed port: validate live policy/revisions/suppression and write using ONLY this tx.
   * Return the actual added/updated count (0..batch.length), zero for no effect.
   * No nested Harness commits, network, or external side effects. */
  apply(tx: Tx, batch: AutomaticBatch, source: { conversationId: string; requestId: string }): Promise<number>;
};

async function completedUserInput(tx: Tx, job: Job, ports: AutomaticPorts): Promise<string | undefined> {
  if (!await ports.registered(tx, job) || !await ports.privateRequest(tx, job, job.requestId)) return;
  const nativeId = job.nativeId as ConversationId;
  const conversation = await tx.conversation(nativeId);
  if (!conversation || conversation.owner || conversation.parent) return;
  const submission = await tx.submissionByRequest(nativeId, job.requestId);
  if (submission?.type !== 'input' || submission.status !== 'done' || submission.answer !== job.answerId || submission.entry >= submission.answer) return;
  const user = await tx.entry(submission.entry);
  const answer = await tx.entry(submission.answer);
  if (user?.conversationId !== nativeId || answer?.conversationId !== nativeId || user.kind !== 'pi.user' || answer.kind !== 'pi.assistant') return;
  const message = user.model?.length === 1 ? user.model[0] : undefined;
  const response = answer.model?.length === 1 ? answer.model[0] : undefined;
  if (message?.role !== 'user' || typeof message.content !== 'string' || response?.role !== 'assistant' || response.stopReason !== 'stop') return;
  const input = normalizeAutomaticInput(message.content);
  return automaticInputAllowed(input) ? input : undefined;
}

async function cancellable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void;
  const stop = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(new Error('extraction_cancelled'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try { return await Promise.race([operation, stop]); }
  finally { signal.removeEventListener('abort', cancel); }
}

/** Inert factory: installation, private-mode binding and reconciliation are explicit integrator responsibilities. */
export function createAutomaticMemory(ports: AutomaticPorts) {
  // One factory per Harness/Session. Keep the slot until the actual provider promise settles, even after timeout.
  let active: Promise<void> | undefined;
  let bound: Harness | undefined;
  async function infer(input: string, runtime: Runtime, beforeDispatch: () => Promise<boolean>) {
    while (active) await cancellable(active, runtime.signal);
    let release!: () => void;
    const slot = new Promise<void>(resolve => { release = resolve; });
    active = slot;
    try {
      if (!await beforeDispatch()) { active = undefined; release(); return undefined; }
    } catch (error) { active = undefined; release(); throw error; }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (runtime.signal.aborted) cancel();
    else runtime.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, AUTOMATIC_LIMITS.milliseconds);
    const request = Promise.resolve().then(() => controller.signal.aborted ? Promise.reject(new Error('extraction_cancelled')) : ports.infer!(input, controller.signal));
    void request.finally(() => { if (active === slot) active = undefined; release(); }).catch(() => {});
    try { return await cancellable(request, controller.signal); }
    finally { clearTimeout(timer); runtime.signal.removeEventListener('abort', cancel); }
  }
  async function finish(tx: Tx, job: Job, taskId: TaskId, status: Result['status'], count = 0) {
    const receipt = await tx.doc(AutomaticReceipt, receiptKey(job), null);
    checked(receiptSchema, receipt);
    if (receipt.taskId !== taskId || receipt.status !== 'reserved') throw new Error('invalid_automatic_receipt');
    const capacity = await tx.doc(Capacity);
    checked(capacitySchema, capacity);
    if (capacity.active === 0) throw new Error('invalid_automatic_capacity');
    capacity.active--;
    receipt.status = status;
    return { status: 'terminal' as const, outcome: { status: 'completed' as const, result: { status, count } } };
  }
  const task = defineTask<Job, Checkpoint, Result>({
    name: 'wivyn.memory.extract', version: 1, initial: () => ({ phase: 'resolve' }),
    phases: {
      async resolve(current, runtime, context) {
        const job = checked(jobSchema, current.input);
        checked(checkpointSchema, current.state.checkpoint);
        await runtime.commit(async tx => {
          const userInput = await completedUserInput(tx, job, ports);
          if (!ports.infer || !await ports.enabled(tx) || userInput === undefined) return finish(tx, job, runtime.taskId, 'skipped');
          return { status: 'running', checkpoint: { phase: 'extract', userInput, attempts: 0, retryAt: 0 } };
        }, context);
      },
      async extract(current, runtime, context) {
        const job = checked(jobSchema, current.input);
        const state = checked(checkpointSchema, current.state.checkpoint);
        if (state.phase !== 'extract') throw new Error('invalid_automatic_phase');
        if (state.retryAt > runtime.now()) { await runtime.sleepUntil(state.retryAt, state, context); return; }
        let raw: string | undefined;
        let dispatched = false;
        try {
          raw = await infer(state.userInput, runtime, async () => {
            await runtime.commit(async tx => {
              if (!ports.infer || state.attempts >= AUTOMATIC_LIMITS.attempts || !await ports.enabled(tx)) return finish(tx, job, runtime.taskId, 'skipped');
              dispatched = true;
              // Consume the attempt BEFORE dispatch. Restart cannot get a free third provider invocation.
              return { status: 'running', checkpoint: { ...state, attempts: state.attempts + 1, retryAt: runtime.now() + 1_000 * 2 ** state.attempts } };
            }, context);
            return dispatched;
          });
        } catch {
          if (runtime.signal.aborted) return; // Native close/abort owns recovery; leave the consumed attempt durable.
          await runtime.commit(async tx => !dispatched || state.attempts + 1 >= AUTOMATIC_LIMITS.attempts
            ? finish(tx, job, runtime.taskId, 'skipped')
            : { status: 'running', checkpoint: { ...state, attempts: state.attempts + 1, retryAt: runtime.now() + 1_000 * 2 ** state.attempts } }, context);
          return;
        }
        if (raw === undefined) return;
        let batch: AutomaticBatch;
        try { batch = validateAutomaticResult(raw, state.userInput, job); }
        catch { await runtime.commit(tx => finish(tx, job, runtime.taskId, 'skipped'), context); return; }
        // Durable validated result checkpoint precedes any Store/policy port invocation.
        await runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'apply', batch } }), context);
      },
      async apply(current, runtime, context) {
        const job = checked(jobSchema, current.input);
        const state = checked(checkpointSchema, current.state.checkpoint);
        if (state.phase !== 'apply') throw new Error('invalid_automatic_phase');
        await cancellable(ports.coordinate(() => runtime.commit(async tx => {
          const userInput = await completedUserInput(tx, job, ports);
          if (userInput === undefined || !await ports.enabled(tx) || state.batch.length === 0) return finish(tx, job, runtime.taskId, 'skipped');
          const batch = validateAutomaticResult(JSON.stringify({ candidates: state.batch.map(item => item.candidate) }), userInput, job);
          if (!isDeepStrictEqual(batch, state.batch)) throw new Error('invalid_automatic_evidence');
          const count = integer.max(batch.length).parse(await ports.apply(tx, batch, job));
          // Store changes, processing receipt, capacity release and native task outcome share ONE commit.
          return finish(tx, job, runtime.taskId, count > 0 ? 'applied' : 'skipped', count);
        }, context)), runtime.signal);
      },
    },
    async abort(current, runtime, context) {
      await runtime.commit(tx => finish(tx, checked(jobSchema, current.input), runtime.taskId, 'skipped'), context);
    },
  });
  const extension = defineExtension({ name: 'wivyn.hiraeth.auto', tasks: [task] });
  return {
    task, extension,
    bind(harness: Harness, context: Context = BACKGROUND_CONTEXT) {
      if (bound) throw new Error('automatic_already_bound');
      bound = harness;
      return {
        /** The subscribeCommits listener only signals synchronously. Caller coalesces/defer-drains outside it. */
        observe(signal: () => void) {
          return harness.subscribeCommits(publication => {
            if (publication.changes.some(change => change.type === 'entry' || change.type === 'submission' || change.type === 'task')) signal();
          });
        },
        /** One bounded page per registered conversation. Call once BEFORE resume/submits to establish upgrade baseline.
         * Repeat after startup/signals while `more`; first use snapshots only the latest entry, never historical backfill. */
        async reconcile(conversation: AutomaticConversation): Promise<{ more: boolean; scheduled: number }> {
          const source = checked(sourceSchema, conversation);
          const nativeId = source.nativeId as ConversationId;
          return harness.commit(async tx => {
            if (!await ports.registered(tx, source)) return { more: false, scheduled: 0 };
            const native = await tx.conversation(nativeId);
            if (!native || native.owner || native.parent) return { more: false, scheduled: 0 };
            const existing = await completionCursor(tx, source);
            if (!existing) return { more: false, scheduled: 0 };
            const cursor = existing;
            const page = await tx.scanEntries({ conversationId: nativeId, minEntryId: (cursor.after + 1) as EntryId, order: 'ascending' }, AUTOMATIC_LIMITS.page);
            const capacity = await tx.doc(Capacity);
            checked(capacitySchema, capacity);
            const reservations: { job: Job; receipt: Draft<z.infer<typeof receiptSchema>> }[] = [];
            let more = page.next !== undefined;
            answers: for (const answer of page.items) {
              if (answer.kind === 'pi.assistant') {
                const matches = z.strictObject({ requests: z.array(z.uuid()).max(32), more: z.boolean() }).parse(await ports.requestsForAnswer(tx, source, answer, cursor.answerOffset));
                if (matches.more && matches.requests.length === 0) throw new Error('invalid_automatic_page');
                for (const requestId of new Set(matches.requests)) {
                  const job = { ...source, requestId, answerId: answer.id };
                  if (!ports.infer || !await ports.enabled(tx) || await completedUserInput(tx, job, ports) === undefined) continue;
                  const receipt = await tx.doc(AutomaticReceipt, receiptKey(job), null);
                  checked(receiptSchema, receipt);
                  if (receipt.taskId !== null) continue;
                  // Leave this answer unconsumed; the next task terminal signal retries it without a busy drain loop.
                  if (capacity.active + reservations.length >= AUTOMATIC_LIMITS.active) { more = false; break answers; }
                  reservations.push({ job, receipt });
                }
                if (matches.more) {
                  cursor.answerOffset += matches.requests.length;
                  more = true;
                  break;
                }
              }
              cursor.answerOffset = 0;
              cursor.after = answer.id;
            }
            // Pi Durable forbids table reads after the first table write: verify the entire page before creating tasks.
            for (const { job, receipt } of reservations) {
              receipt.taskId = await tx.createTask(task, job, { ownership: { kind: 'conversation' }, conversationId: nativeId, background: true });
            }
            capacity.active += reservations.length;
            return { more, scheduled: reservations.length };
          }, context);
        },
      };
    },
  };
}

async function completionCursor(tx: Tx, source: AutomaticConversation) {
  const cursor = await tx.doc(AutomaticCursor, source.nativeId as ConversationId, 'completion', source.conversationId);
  checked(cursorSchema, cursor);
  if (cursor.conversationId !== source.conversationId) throw new Error('invalid_automatic_cursor');
  if (!cursor.initialized) {
    const newest = await tx.scanEntries({ conversationId: source.nativeId as ConversationId, order: 'descending' }, 1);
    cursor.after = newest.items[0]?.id ?? 0;
    cursor.initialized = true;
    return undefined;
  }
  return cursor;
}
