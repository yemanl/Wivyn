import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { activity, serve, VineError } from '@wivyn/accord';
import { defineVine } from '@wivyn/vine';
import type { ConversationsApi } from '../conversations/index.js';
import { attachActivity } from './stream.js';

type Attachment = Awaited<ReturnType<typeof attachActivity>>;

/**
 * Activity: the live state of the conversation a window shows, as a bounded stream the window polls. One window shows
 * one conversation, so attaching replaces the previous stream, and attach and detach take turns.
 */
export default defineVine(ctx => {
  let attached: Attachment | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = queue.then(operation);
    queue = task.catch(() => {});
    return task;
  }
  const stream = (streamId: string): Attachment => {
    if (!attached || attached.streamId !== streamId) throw new VineError('unknown_stream');
    return attached;
  };

  return {
    name: 'activity',
    essential: true,
    description: 'The live activity of the conversation on screen.',
    methods: serve(activity, {
      attach: ({ conversationId }) => serialize(async () => {
        const conversations = ctx.use<ConversationsApi>('conversations');
        const conversation = await conversations.resolve(conversationId);
        await attached?.close();
        attached = undefined;
        attached = await attachActivity({ conversation, conversationId,
          recentRequestIds: () => conversations.requestIds(conversationId),
          secrets: [process.env.WIVYN_MODEL_API_KEY ?? '', process.env.WIVYN_WEB_API_KEY ?? ''],
        }, context);
        return { streamId: attached.streamId };
      }),
      poll: async ({ streamId }) => stream(streamId).poll(),
      detach: ({ streamId }) => serialize(async () => {
        if (attached?.streamId === streamId) { await attached.close(); attached = undefined; }
        return null;
      }),
    }),
    async stop() {
      await queue;
      await attached?.close();
    },
  };
});
