import {
  GenerationTask,
  LiveDoc,
  defineSignal,
  defineTask,
  defineTool,
  hook,
  hookTask,
  wrapTool,
  type Harness,
  type HarnessSettings,
  type HookApi,
  type ConversationId,
  type TaskId,
  type Tx,
  type YieldDecision,
} from '@earendil-works/pi-durable';
import {
  Admissions,
  FeedbackEntry,
  normalizeFeedbackEntryData,
} from '../../modules/conversations/registry.js';
import type { FeedbackDecision } from '../../modules/conversations/types.js';
import {
  BACKGROUND_CONTEXT,
  Type,
  defineModule,
  type ModuleContext,
  type ModuleFactory,
} from '../../runtime/module.js';

export function createContextCapture(name = 'harness-eval-context') {
  let context: ModuleContext | undefined;
  const module: ModuleFactory = defineModule(ctx => {
    context = ctx;
    return { name };
  });
  return {
    module,
    get context() {
      if (!context) throw new Error('context_capture_not_started');
      return context;
    },
  };
}

export function createSettingsOverride(
  settings: HarnessSettings,
  name = 'harness-eval-settings',
): ModuleFactory {
  return defineModule(() => ({
    name,
    provides: { settings: () => settings },
  }));
}

const ReviewSignal = defineSignal({
  name: 'wivyn.eval.review.decision',
  version: 1,
  schema: Type.Object({
    kind: Type.Union([
      Type.Literal('continue'),
      Type.Literal('accept'),
      Type.Literal('invalid'),
      Type.Literal('fail'),
    ]),
    text: Type.Optional(Type.String()),
  }),
});

type ReviewSignalValue = {
  kind: 'continue' | 'accept' | 'invalid' | 'fail';
  text?: string;
  reason?: string;
  summary?: string;
};

export type ReviewInput = {
  label: string;
  mode: 'wait' | 'continue' | 'accept' | 'invalid' | 'timeout';
  continuation?: string;
  timeoutMs?: number;
  reason?: string;
  summary?: string;
};

export type ReviewHandle = {
  readonly taskId: TaskId<YieldDecision | { verdict: 'invalid' }>;
  readonly conversationId: ConversationId;
  readonly input: ReviewInput;
};

type ReviewAttribution = {
  conversationId: string;
  delegationRequestId: string | null;
  runRequestIds: string[];
  candidateAnswerEntryId: number;
  generationTaskId: number;
};

type ReviewState =
  | { phase: 'start' }
  | { phase: 'decide'; attribution?: ReviewAttribution }
  | { phase: 'timeout'; attribution?: ReviewAttribution };
type ReviewResult = YieldDecision | { verdict: 'invalid' };

async function readReviewAttribution(
  tx: Tx,
  conversationId: ConversationId,
  ownerTaskId: TaskId | undefined,
): Promise<ReviewAttribution | undefined> {
  const live = await tx.doc(LiveDoc, conversationId);
  const admissions = await tx.doc(Admissions, conversationId);
  const candidateAnswerEntryId = live.run?.yield?.answer as number | undefined;
  const generationTaskId = (ownerTaskId as number | undefined) ?? (live.run?.taskId as number | undefined);
  if (candidateAnswerEntryId === undefined || generationTaskId === undefined) return undefined;
  const runInputs = live.run?.inputs ?? [];
  const runRequestIds: string[] = [];
  for (const subId of runInputs) {
    const sub = await tx.submission(subId);
    if (sub?.requestId) runRequestIds.push(sub.requestId);
  }
  return {
    conversationId: admissions.conversationId,
    delegationRequestId: runRequestIds[0] ?? null,
    runRequestIds,
    candidateAnswerEntryId,
    generationTaskId,
  };
}

const ReviewBarrierSignal = defineSignal({
  name: 'wivyn.eval.review.barrier',
  version: 1,
  schema: Type.Object({ release: Type.Boolean() }),
});

const DEFAULT_REVIEW_WAIT_TIMEOUT_MS = 30_000;

export function createReviewGate(
  choose: (input: {
    readonly text: string;
    readonly index: number;
    readonly answer: unknown;
  }) => ReviewInput | undefined,
  options?: {
    readonly recordFeedback?: boolean;
    readonly producer?: string;
    readonly holdAfterReview?: boolean;
    readonly onReviewStart?: (taskId: TaskId) => void | Promise<void>;
    readonly onAfterReviewSleep?: (taskId: TaskId) => void | Promise<void>;
    readonly onAfterReviewCommit?: (decision: FeedbackDecision, taskId: TaskId) => void | Promise<void>;
  },
) {
  const recordFeedback = options?.recordFeedback ?? true;
  const producer = options?.producer ?? 'harness-eval-review';
  const holdAfterReview = options?.holdAfterReview ?? false;
  const onReviewStart = options?.onReviewStart;
  const onAfterReviewSleep = options?.onAfterReviewSleep;
  const onAfterReviewCommit = options?.onAfterReviewCommit;
  const handles: ReviewHandle[] = [];
  const barrierTaskIds: TaskId<YieldDecision>[] = [];
  const waiters: Array<{
    predicate: (handle: ReviewHandle) => boolean;
    resolve: (handle: ReviewHandle) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  let harness: Harness | undefined;
  let index = 0;

  const rejectAllWaiters = (reason: string) => {
    while (waiters.length > 0) {
      const waiter = waiters.pop()!;
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  };

  const note = (handle: ReviewHandle) => {
    if (handles.some(item => item.taskId === handle.taskId)) return;
    handles.push(handle);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i]!;
      if (!waiter.predicate(handle)) continue;
      waiters.splice(i, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(handle);
    }
  };

  const appendFeedback = async (
    tx: Tx,
    conversationId: ConversationId,
    reviewTaskId: TaskId,
    decidedAt: number,
    attribution: ReviewAttribution | undefined,
    decision: FeedbackDecision,
    extra?: { reason?: string | undefined; summary?: string | undefined },
  ) => {
    if (!recordFeedback || !attribution) return;
    const data = normalizeFeedbackEntryData({
      producer,
      reviewTaskId: reviewTaskId as number,
      generationTaskId: attribution.generationTaskId,
      conversationId: attribution.conversationId,
      delegationRequestId: attribution.delegationRequestId,
      runRequestIds: [...attribution.runRequestIds],
      candidateAnswerEntryId: attribution.candidateAnswerEntryId,
      decision,
      decidedAt,
      ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
      ...(extra?.summary !== undefined ? { summary: extra.summary } : {}),
    });
    await tx.appendEntry(FeedbackEntry, conversationId, { data });
  };

  const ReviewBarrierTask = defineTask<Record<string, never>, { phase: 'start' | 'done' }, YieldDecision>({
    name: 'wivyn.eval.review.barrier',
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, context) => {
        if (!barrierTaskIds.includes(task.id)) barrierTaskIds.push(task.id);
        await runtime.commit(
          async () => ({
            status: 'sleeping',
            signals: [ReviewBarrierSignal.key('release')],
            checkpoint: { phase: 'done' },
          }),
          context,
        );
      },
      done: async (_task, runtime, context) => {
        await runtime.commit(
          async () => ({
            status: 'terminal',
            outcome: { status: 'completed', result: {} },
          }),
          context,
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        async () => ({
          status: 'terminal',
          outcome: { status: 'aborted', reason: 'barrier_aborted' },
        }),
        context,
      );
    },
  });

  const ReviewTask = defineTask<ReviewInput, ReviewState, ReviewResult>({
    name: 'wivyn.eval.review',
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, context) => {
        await onReviewStart?.(runtime.taskId);
        note({ taskId: task.id, conversationId: task.conversationId, input: task.input });
        switch (task.input.mode) {
          case 'accept':
            await runtime.commit(async tx => {
              const attribution = await readReviewAttribution(tx, task.conversationId, task.owner);
              await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'accept', {
                reason: task.input.reason,
                summary: task.input.summary,
              });
              return {
                status: 'terminal',
                outcome: { status: 'completed', result: {} },
              };
            }, context);
            await onAfterReviewCommit?.('accept', runtime.taskId);
            return;
          case 'continue':
            await runtime.commit(async tx => {
              const attribution = await readReviewAttribution(tx, task.conversationId, task.owner);
              await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'continue', {
                reason: task.input.reason,
                summary: task.input.summary,
              });
              return {
                status: 'terminal',
                outcome: {
                  status: 'completed',
                  result: { continue: task.input.continuation ?? 'Continue the work.' },
                },
              };
            }, context);
            await onAfterReviewCommit?.('continue', runtime.taskId);
            return;
          case 'invalid':
            await runtime.commit(async tx => {
              const attribution = await readReviewAttribution(tx, task.conversationId, task.owner);
              await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'failed', {
                reason: 'invalid_verdict',
              });
              return {
                status: 'terminal',
                outcome: { status: 'completed', result: { verdict: 'invalid' } },
              };
            }, context);
            return;
          case 'timeout':
            await runtime.sleepUntil(
              runtime.now() + (task.input.timeoutMs ?? 50),
              { phase: 'timeout' },
              context,
            );
            return;
          case 'wait':
            await runtime.commit(async tx => {
              const attribution = await readReviewAttribution(tx, task.conversationId, task.owner);
              return {
                status: 'sleeping',
                signals: [ReviewSignal.key('decision')],
                checkpoint: {
                  phase: 'decide',
                  ...(attribution ? { attribution } : {}),
                },
              };
            }, context);
            await onAfterReviewSleep?.(runtime.taskId);
            return;
        }
      },
      decide: async (task, runtime, context) => {
        const state = await runtime.readSignal(ReviewSignal, 'decision', context);
        const value: ReviewSignalValue = state?.kind === 'value' ? state.value : { kind: 'fail' };
        const savedAttribution =
          task.state.checkpoint.phase === 'decide' ? task.state.checkpoint.attribution : undefined;
        if (value.kind === 'continue') {
          await runtime.commit(async tx => {
            const attribution =
              savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
            await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'continue', {
              reason: value.reason ?? task.input.reason,
              summary: value.summary ?? task.input.summary,
            });
            return {
              status: 'terminal',
              outcome: {
                status: 'completed',
                result: { continue: value.text ?? 'Continue the work.' },
              },
            };
          }, context);
          await onAfterReviewCommit?.('continue', runtime.taskId);
          return;
        }
        if (value.kind === 'accept') {
          await runtime.commit(async tx => {
            const attribution =
              savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
            await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'accept', {
              reason: value.reason ?? task.input.reason,
              summary: value.summary ?? task.input.summary,
            });
            return {
              status: 'terminal',
              outcome: { status: 'completed', result: {} },
            };
          }, context);
          await onAfterReviewCommit?.('accept', runtime.taskId);
          return;
        }
        if (value.kind === 'invalid') {
          await runtime.commit(async tx => {
            const attribution =
              savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
            await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'failed', {
              reason: 'invalid_verdict',
            });
            return {
              status: 'terminal',
              outcome: { status: 'completed', result: { verdict: 'invalid' } },
            };
          }, context);
          return;
        }
        await runtime.commit(async tx => {
          const attribution =
            savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
          await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'failed', {
            reason: value.reason ?? 'review_failed',
          });
          return {
            status: 'terminal',
            outcome: { status: 'failed', error: { message: 'review_failed' } },
          };
        }, context);
      },
      timeout: async (task, runtime, context) => {
        const savedAttribution =
          task.state.checkpoint.phase === 'timeout' ? task.state.checkpoint.attribution : undefined;
        await runtime.commit(async tx => {
          const attribution =
            savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
          await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'failed', {
            reason: 'review_timeout',
          });
          return {
            status: 'terminal',
            outcome: { status: 'failed', error: { message: 'review_timeout' } },
          };
        }, context);
      },
    },
    abort: async (task, runtime, context) => {
      const checkpoint = task.state.checkpoint;
      const savedAttribution =
        checkpoint.phase === 'decide' || checkpoint.phase === 'timeout'
          ? checkpoint.attribution
          : undefined;
      await runtime.commit(async tx => {
        const attribution =
          savedAttribution ?? (await readReviewAttribution(tx, task.conversationId, task.owner));
        await appendFeedback(tx, task.conversationId, runtime.taskId, runtime.now(), attribution, 'aborted', {
          reason: 'review_cancelled',
        });
        return {
          status: 'terminal',
          outcome: { status: 'aborted', reason: 'review_cancelled' },
        };
      }, context);
    },
  });

  const module: ModuleFactory = defineModule(ctx => {
    return {
      name: 'harness-eval-review',
      tasks: holdAfterReview ? [ReviewTask, ReviewBarrierTask] : [ReviewTask],
      hooks: [
        hook(GenerationTask, {
          async onYield(answer, _api: HookApi, _context) {
            const text = Array.isArray(answer.content)
              ? answer.content
                  .flatMap(block =>
                    block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
                  )
                  .join('\n')
              : typeof answer.content === 'string'
                ? answer.content
                : '';
            const input = choose({ text, index, answer });
            index += 1;
            if (!input) return undefined;
            const tasks = holdAfterReview
              ? [hookTask(ReviewTask, input), hookTask(ReviewBarrierTask, {})]
              : [hookTask(ReviewTask, input)];
            return { kind: 'tasks', tasks };
          },
        }),
      ],
      start() {
        harness = ctx.harness();
      },
      stop() {
        harness = undefined;
        rejectAllWaiters('review_gate_stopped');
      },
    };
  });

  return {
    module,
    get handles() {
      return handles;
    },
    get barrierTaskIds() {
      return barrierTaskIds;
    },
    waitFor(
      predicate: (handle: ReviewHandle) => boolean = () => true,
      waitOptions?: { readonly timeoutMs?: number; readonly signal?: AbortSignal },
    ) {
      const existing = handles.find(predicate);
      if (existing) return Promise.resolve(existing);
      const timeoutMs = waitOptions?.timeoutMs ?? DEFAULT_REVIEW_WAIT_TIMEOUT_MS;
      return new Promise<ReviewHandle>((resolve, reject) => {
        if (waitOptions?.signal?.aborted) {
          reject(new Error('review_wait_aborted'));
          return;
        }
        const entry: (typeof waiters)[number] = {
          predicate,
          resolve: handle => {
            waitOptions?.signal?.removeEventListener('abort', onAbort);
            resolve(handle);
          },
          reject: err => {
            waitOptions?.signal?.removeEventListener('abort', onAbort);
            reject(err);
          },
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            waitOptions?.signal?.removeEventListener('abort', onAbort);
            reject(new Error(`review_wait_timeout_after_${timeoutMs}ms`));
          }, timeoutMs),
        };
        const onAbort = () => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          clearTimeout(entry.timer);
          reject(new Error('review_wait_aborted'));
        };
        entry.timer.unref?.();
        waitOptions?.signal?.addEventListener('abort', onAbort, { once: true });
        waiters.push(entry);
      });
    },
    async releaseBarriers() {
      if (!harness) throw new Error('review_gate_not_started');
      for (const taskId of barrierTaskIds) {
        await harness.signal(taskId, ReviewBarrierSignal, 'release', { release: true }, BACKGROUND_CONTEXT);
      }
    },
    abortWaiters(reason = 'review_wait_cancelled') {
      rejectAllWaiters(reason);
    },
    async decide(
      handle: ReviewHandle,
      value: ReviewSignalValue,
    ): Promise<Awaited<ReturnType<Harness['signal']>>> {
      if (!harness) throw new Error('review_gate_not_started');
      return harness.signal(handle.taskId, ReviewSignal, 'decision', value, BACKGROUND_CONTEXT);
    },
  };
}

export function createReminderFault(mode: 'before' | 'after' | 'off') {
  let state: 'before' | 'after' | 'off' = mode;
  const placeholder = defineTool({
    name: 'reminder_set',
    description: 'Synthetic placeholder used only to select the reminder_set wrapper.',
    parameters: Type.Object({}),
    async execute() {
      return {};
    },
  });
  const module: ModuleFactory = defineModule(() => ({
    name: 'harness-eval-reminder-fault',
    wraps: [
      wrapTool(placeholder, tool => ({
        ...tool,
        async execute(args, api, context) {
          if (state === 'before') {
            state = 'off';
            throw new Error('synthetic_receipt_lost_before_apply');
          }
          const result = await tool.execute(args, api, context);
          if (state === 'after') {
            state = 'off';
            throw new Error('synthetic_receipt_lost_after_apply');
          }
          return result;
        },
      })),
    ],
  }));
  return {
    module,
    setMode(next: 'before' | 'after' | 'off') {
      state = next;
    },
  };
}

export function createBookingGate() {
  const bookings: Array<{ hotel: string; at: number }> = [];
  const booking = defineTool({
    name: 'booking_create',
    description: 'Synthetic external booking used only by the Harness evaluation.',
    parameters: Type.Object({ hotel: Type.String({ minLength: 1 }) }),
    async execute({ hotel }) {
      bookings.push({ hotel, at: Date.now() });
      return {
        output: [{ type: 'text', text: JSON.stringify({ booked: hotel }) }],
      };
    },
  });
  const module: ModuleFactory = defineModule(() => ({
    name: 'harness-eval-booking',
    tools: [booking],
  }));
  return {
    module,
    bookings,
  };
}
