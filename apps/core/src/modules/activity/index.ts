import { activity, serve, ModuleError } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule } from '../../runtime/module.js';
import { attachActivity } from './stream.js';

type Attachment = Awaited<ReturnType<typeof attachActivity>>;

/**
 * Activity: the live state of the conversation a window shows, as a bounded stream the window polls. One window shows
 * one conversation, so attaching replaces the previous stream, and attach and detach take turns.
 */
export default defineModule(ctx => {
  let attached: Attachment | undefined;
  // Keys saved through Settings live in config.json and web.json, not the environment, and change while a stream is open.
  let secrets: string[] = [];
  async function refreshSecrets() {
    const keys = [process.env.WIVYN_MODEL_API_KEY ?? '', process.env.WIVYN_WEB_API_KEY ?? ''];
    if (ctx.has('models')) keys.push(...ctx.use('models').keys());
    if (ctx.has('web')) keys.push(...await ctx.use('web').keys());
    secrets = [...new Set(keys.map(key => key.trim()).filter(Boolean))];
  }
  let queue: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = queue.then(operation);
    queue = task.catch(() => {});
    return task;
  }
  const stream = (streamId: string): Attachment => {
    if (!attached || attached.streamId !== streamId) throw new ModuleError('unknown_stream');
    return attached;
  };

  return {
    name: 'activity',
    description: 'The live activity of the conversation on screen.',
    methods: serve(activity, {
      attach: ({ conversationId }) => serialize(async () => {
        const conversations = ctx.use('conversations');
        const conversation = await conversations.resolve(conversationId);
        await attached?.close();
        attached = undefined;
        await refreshSecrets();
        attached = await attachActivity({ conversation, conversationId,
          recentRequestIds: () => conversations.requestIds(conversationId),
          get secrets() { return secrets; },
        }, context);
        return { streamId: attached.streamId };
      }),
      poll: async ({ streamId }) => stream(streamId).poll(),
      detach: ({ streamId }) => serialize(async () => {
        if (attached?.streamId === streamId) { await attached.close(); attached = undefined; }
        return null;
      }),
    }),
    ready() {
      if (ctx.has('models')) ctx.use('models').onChange(refreshSecrets);
      if (ctx.has('web')) ctx.use('web').onChange(refreshSecrets);
    },
    async stop() {
      await queue;
      await attached?.close();
    },
  };
});
