import { Type } from '@earendil-works/pi-ai';
import { defineDocFamily, defineTool } from '@earendil-works/pi-durable';
import type { ConversationId } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { ask, ASK_LIMITS, ASK_TOOL, serve, VineError } from '@wivyn/accord';
import { defineVine, type VineTool } from '../../trellis/vine.js';
import type { ConversationsApi } from '../conversations/index.js';

/** The answer, saved before the waiting call is woken, so a restart finds it instead of asking again. */
const AskAnswerDoc = defineDocFamily<{ answer: string | null }, null>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.ask', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', family: true,
  initial: () => ({ answer: null }),
});

const parameters = Type.Object({
  question: Type.String({ minLength: 1, maxLength: ASK_LIMITS.question, description: 'One clear question, in the owner\'s language.' }),
  detail: Type.Optional(Type.String({ maxLength: ASK_LIMITS.detail, description: 'Context the owner needs to decide.' })),
  options: Type.Optional(Type.Array(Type.Object({
    label: Type.String({ minLength: 1, maxLength: ASK_LIMITS.label }),
    description: Type.Optional(Type.String({ maxLength: ASK_LIMITS.description })),
  }), { minItems: 2, maxItems: ASK_LIMITS.options, description: '2 to 4 choices.' })),
  allowText: Type.Optional(Type.Boolean({ description: 'Whether the owner may answer in their own words (default true).' })),
});

type Waiting = { labels: string[] | null; resolve(answer: string): void };

/**
 * Ask: the `ask_owner` tool and its `answer` method. The call waits, without a timeout, until the owner answers; the
 * turn stops there. It is replay-safe: after a restart it waits again, or returns the answer saved meanwhile.
 * Stopping the turn aborts the wait, and the ask closes unanswered.
 */
export default defineVine(ctx => {
  const waiting = new Map<string, Waiting>();
  const key = (conversationId: ConversationId, callId: string) => `${conversationId}:${callId}`;

  const tool: VineTool = {
    ...defineTool({
      name: ASK_TOOL,
      description: 'Ask the owner a question and wait for the answer. Use it only when a decision is genuinely the owner\'s: '
        + 'the turn stops until they answer, and the answer comes back as this tool\'s result. Offer 2 to 4 options when '
        + 'the choices are clear. Never use it to ask permission for ordinary work.',
      parameters,
      replay: 'safe',
      async execute(args, api, context) {
        const labels = args.options?.length && args.allowText === false ? args.options.map(option => option.label.trim()) : null;
        const id = key(api.conversationId, api.callId);
        const answered = new Promise<string>(resolve => waiting.set(id, { labels, resolve }));
        try {
          // Registered first, so an answer saved after this read still wakes the call.
          const saved = await api.commit(async tx => (await tx.doc(AskAnswerDoc, api.conversationId, api.callId, null)).answer, context);
          const signal = context.abortSignal;
          const answer = saved ?? await new Promise<string>((resolve, reject) => {
            if (signal?.aborted) return reject(new Error('stopped'));
            signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
            void answered.then(resolve);
          });
          return { output: [{ type: 'text', text: `The owner answered: ${answer}` }], details: { answer } };
        } finally {
          waiting.delete(id);
        }
      },
    }) as VineTool,
    effect: 'none',
  };

  return {
    name: 'ask',
    description: 'ask_owner: Wivyn stops and waits for the owner\'s answer.',
    tools: [tool],
    methods: serve(ask, {
      /**
       * Save the answer, then wake the waiting call. Idempotent: the same answer again succeeds, a different one
       * conflicts. Only a call that is waiting now takes a first answer.
       */
      async answer({ conversationId, callId, answer }) {
        const conversation = await ctx.use<ConversationsApi>('conversations').resolve(conversationId);
        const wake = await conversation.commit(async tx => {
          const doc = await tx.doc(AskAnswerDoc, conversation.id, callId, null);
          if (doc.answer !== null) {
            if (doc.answer !== answer) throw new VineError('answer_conflict');
            return () => {};
          }
          const call = waiting.get(key(conversation.id, callId));
          if (!call) throw new VineError('unknown_ask');
          if (call.labels && !call.labels.includes(answer)) throw new VineError('invalid_answer');
          doc.answer = answer;
          return () => call.resolve(answer);
        }, context);
        wake();
        return { callId, answer };
      },
    }),
  };
});
