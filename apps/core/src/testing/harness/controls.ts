import {
  GenerationTask,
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
  type YieldDecision,
} from '@earendil-works/pi-durable';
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
};

export type ReviewInput = {
  label: string;
  mode: 'wait' | 'continue' | 'accept' | 'invalid' | 'timeout';
  continuation?: string;
  timeoutMs?: number;
};

export type ReviewHandle = {
  readonly taskId: TaskId<YieldDecision | { verdict: 'invalid' }>;
  readonly conversationId: ConversationId;
  readonly input: ReviewInput;
};

type ReviewState = { phase: 'start' } | { phase: 'decide' } | { phase: 'timeout' };
type ReviewResult = YieldDecision | { verdict: 'invalid' };

export function createReviewGate(
  choose: (input: {
    readonly text: string;
    readonly index: number;
    readonly answer: unknown;
  }) => ReviewInput | undefined,
) {
  const handles: ReviewHandle[] = [];
  const waiters: Array<{
    predicate: (handle: ReviewHandle) => boolean;
    resolve: (handle: ReviewHandle) => void;
  }> = [];
  let harness: Harness | undefined;
  let index = 0;

  const note = (handle: ReviewHandle) => {
    if (handles.some(item => item.taskId === handle.taskId)) return;
    handles.push(handle);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i]!;
      if (!waiter.predicate(handle)) continue;
      waiters.splice(i, 1);
      waiter.resolve(handle);
    }
  };

  const ReviewTask = defineTask<ReviewInput, ReviewState, ReviewResult>({
    name: 'wivyn.eval.review',
    version: 1,
    initial: () => ({ phase: 'start' }),
    phases: {
      start: async (task, runtime, context) => {
        note({ taskId: task.id, conversationId: task.conversationId, input: task.input });
        switch (task.input.mode) {
          case 'accept':
            await runtime.commit(
              () => ({
                status: 'terminal',
                outcome: { status: 'completed', result: {} },
              }),
              context,
            );
            return;
          case 'continue':
            await runtime.commit(
              () => ({
                status: 'terminal',
                outcome: {
                  status: 'completed',
                  result: { continue: task.input.continuation ?? 'Continue the work.' },
                },
              }),
              context,
            );
            return;
          case 'invalid':
            await runtime.commit(
              () => ({
                status: 'terminal',
                outcome: { status: 'completed', result: { verdict: 'invalid' } },
              }),
              context,
            );
            return;
          case 'timeout':
            await runtime.sleepUntil(
              runtime.now() + (task.input.timeoutMs ?? 50),
              { phase: 'timeout' },
              context,
            );
            return;
          case 'wait':
            await runtime.commit(
              () => ({
                status: 'sleeping',
                signals: [ReviewSignal.key('decision')],
                checkpoint: { phase: 'decide' },
              }),
              context,
            );
            return;
        }
      },
      decide: async (_task, runtime, context) => {
        const state = await runtime.readSignal(ReviewSignal, 'decision', context);
        const value: ReviewSignalValue = state?.kind === 'value' ? state.value : { kind: 'fail' };
        if (value.kind === 'continue') {
          await runtime.commit(
            () => ({
              status: 'terminal',
              outcome: {
                status: 'completed',
                result: { continue: value.text ?? 'Continue the work.' },
              },
            }),
            context,
          );
          return;
        }
        if (value.kind === 'accept') {
          await runtime.commit(
            () => ({
              status: 'terminal',
              outcome: { status: 'completed', result: {} },
            }),
            context,
          );
          return;
        }
        if (value.kind === 'invalid') {
          await runtime.commit(
            () => ({
              status: 'terminal',
              outcome: { status: 'completed', result: { verdict: 'invalid' } },
            }),
            context,
          );
          return;
        }
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'failed', error: { message: 'review_failed' } },
          }),
          context,
        );
      },
      timeout: async (_task, runtime, context) => {
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'failed', error: { message: 'review_timeout' } },
          }),
          context,
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({
          status: 'terminal',
          outcome: { status: 'aborted', reason: 'review_cancelled' },
        }),
        context,
      );
    },
  });

  const module: ModuleFactory = defineModule(ctx => {
    return {
      name: 'harness-eval-review',
      tasks: [ReviewTask],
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
            return { kind: 'tasks', tasks: [hookTask(ReviewTask, input)] };
          },
        }),
      ],
      start() {
        harness = ctx.harness();
      },
      stop() {
        harness = undefined;
      },
    };
  });

  return {
    module,
    get handles() {
      return handles;
    },
    waitFor(predicate: (handle: ReviewHandle) => boolean = () => true) {
      const existing = handles.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise<ReviewHandle>(resolve => {
        waiters.push({ predicate, resolve });
      });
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
