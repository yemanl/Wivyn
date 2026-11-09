import { LiveDoc } from '@earendil-works/pi-durable';
import { ComposerValueSchema, models, serve, ModuleError, type AgentReadiness, type ModelProbeInput } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule, type ModuleFactory } from '../../runtime/module.js';
import { openConfigFile } from './configuration.js';
import { compactionSettingsFor, contextUsage } from './context.js';
import { ModelProbeError, probeModel } from './probe.js';

type ModelRef = { provider: string; modelId: string };

/** What other Modules get from `use('models')`. */
/** One request to the default model outside any conversation. */
export type CompletionRequest = {
  system: string;
  /** The one user message. Untrusted text goes inside JSON in it, and the system prompt says so. */
  input: string;
  maxTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  temperature?: number;
};

export type ModelsApi = {
  readiness(): AgentReadiness;
  /**
   * One request to the default model, for a Module that needs a model of its own: the reply's text, or undefined while
   * no model is ready. `maxTokens` is capped at the model's. A request that fails or does not finish throws. It is not
   * retried.
   */
  complete(request: CompletionRequest): Promise<string | undefined>;
  /** The model a conversation should use: its saved choice while that model still exists, otherwise the default. */
  modelFor(saved: ModelRef | undefined): ModelRef | undefined;
  /** Whether `model` sees images, so a message to it may carry them. */
  seesImages(model: ModelRef | undefined): boolean;
  /** Called after the owner saves a new configuration. */
  onChange(listener: () => Promise<void>): void;
};

declare module '../../runtime/module.js' {
  interface ModuleApis { models: ModelsApi }
}

/**
 * Models: the providers Wivyn can call, the default model, compaction, and each conversation's model. The
 * configuration is `~/.wivyn/config.json`, or the gateway in the environment until that file exists.
 */
export function modelsModule({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}): ModuleFactory {
  return defineModule(async ctx => {
    const file = await openConfigFile(ctx.home, env);
    let current = file.configuration();
    let closed = false;
    const listeners: (() => Promise<void>)[] = [];
    const readiness = (): AgentReadiness => closed ? 'unavailable' : current.readiness;
    const conversations = () => ctx.use('conversations');
    const settings = () => ({ model: file.status(), modelSource: file.source() });

    /** Reach a provider before saving it; the stored key is used when the window sends none. */
    async function probe(input: ModelProbeInput, operation: 'model_discover' | 'model_test') {
      const apiKey = file.keyFor(input.provider, input.baseUrl, input.apiKey);
      if (!apiKey) throw new ModelProbeError('key_required');
      return probeModel({ ...input, apiKey }, operation);
    }

    const seesImages = (ref: ModelRef | undefined) => Boolean(ref && current.models.getModel(ref.provider, ref.modelId)?.input.includes('image'));

    async function composer(conversationId: string) {
      const conversation = await conversations().resolve(conversationId);
      const agent = await conversation.agent(context);
      const model = agent.model && current.models.getModel(agent.model.provider, agent.model.modelId);
      const live = await ctx.harness().snapshot(LiveDoc, conversation.id, context);
      return ComposerValueSchema.parse({
        conversationId,
        models: current.models.getModels().map(item => ({
          id: item.id, label: item.name, provider: item.provider,
          providerName: current.models.getProvider(item.provider)?.name ?? item.provider, contextWindow: item.contextWindow,
        })),
        current: agent.model?.modelId ?? null,
        currentProvider: agent.model?.provider ?? null,
        context: model ? contextUsage(await conversation.context(context), model.contextWindow, Boolean(live?.compactions?.length), current.compaction) : null,
        images: seesImages(agent.model),
      });
    }

    return {
      name: 'models',
      description: 'Model providers, the default model and each conversation\'s model.',
      provides: {
        models: () => current.models,
        settings: () => ({ compaction: compactionSettingsFor(current.models, current.compaction) }),
      },
      api: {
        readiness,
        async complete({ system, input, maxTokens, timeoutMs, signal, temperature = 0.2 }) {
          const model = readiness() === 'ready' && current.model ? current.models.getModel(current.model.provider, current.model.modelId) : undefined;
          if (!model) return undefined;
          const result = await current.models.completeSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: input, timestamp: 0 }] }, { signal, maxTokens: Math.min(maxTokens, model.maxTokens), temperature, timeoutMs, maxRetries: 0 });
          if (result.stopReason !== 'stop') throw new Error(result.errorMessage ?? `the model stopped with ${result.stopReason}`);
          return result.content.map(block => block.type === 'text' ? block.text : '').join('');
        },
        modelFor: saved => saved && current.models.getModel(saved.provider, saved.modelId) ? saved : current.model,
        seesImages,
        onChange: listener => { listeners.push(listener); },
      } satisfies ModelsApi,
      methods: serve(models, {
        readiness: async () => readiness(),
        settings: async () => settings(),
        async save(input) {
          current = await file.save(input);
          for (const listener of listeners) await listener();
          return settings();
        },
        discover: input => probe(input, 'model_discover'),
        test: async input => { await probe(input, 'model_test'); return null; },
        composer: ({ conversationId }) => composer(conversationId),
        async choose({ conversationId, modelId, provider }) {
          const conversation = await conversations().resolve(conversationId);
          const model = provider ? current.models.getModel(provider, modelId) : current.models.getModels().find(item => item.id === modelId);
          if (!model) throw new ModuleError('unknown_model');
          await conversation.configure({ model: { provider: model.provider, modelId: model.id } }, context);
          return composer(conversationId);
        },
      }),
      start() { ctx.harness().subscribeClose(() => { closed = true; }); },
    };
  });
}
