import { createHash } from 'node:crypto';
import { LiveDoc } from '@earendil-works/pi-durable';
import { ComposerValueSchema, models, serve, ModuleError, ThinkingLevelSchema, type AgentReadiness, type ModelProbeInput, type ModelSlot, type ThinkingLevel } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule, type ModuleFactory } from '../../runtime/module.js';
import { openConfigFile } from './configuration.js';
import { compactionSettingsFor, contextUsage } from './context.js';
import { embed } from './embedding.js';
import { CompletionLengthError, CompletionHttpError, CompletionTimeoutError, CompletionWhitespaceError, completionResponse } from './completion.js';
import { ModelProbeError, probeModel } from './probe.js';

type ModelRef = { provider: string; modelId: string };

/** One request to a model outside any conversation. */
export type CompletionRequest = {
  /** The slot whose model answers; the default model when the slot has none, or none that still exists. */
  slot?: ModelSlot;
  system: string;
  /** The one user message. Untrusted text goes inside JSON in it, and the system prompt says so. */
  input: string;
  maxTokens: number;
  /** Wall-clock limit for the entire request, from dispatch through the end of the stream. */
  timeoutMs: number;
  signal: AbortSignal;
  temperature?: number;
  jsonObject?: boolean;
};

export type ModelsApi = {
  readiness(): AgentReadiness;
  /**
   * One request to the slot's model, or the default one, for a Module that needs a model of its own: the reply's text,
   * or undefined while no model is ready. `maxTokens` is capped at the model's. A request that fails or does not finish
   * throws. It is not retried.
   */
  complete(request: CompletionRequest): Promise<string | undefined>;
  completionLimits(): { contextWindow: number; maxTokens: number } | null;
  /**
   * One vector per text from the Embedding model in `config.json`, or null when none is configured or it cannot be
   * called (its provider is gone, disabled, keyless or not OpenAI-compatible). A request that fails throws.
   */
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][] | null>;
  embeddingModel(): { fingerprint: string; dimensions: number } | null;
  /** The model a conversation should use: its saved choice while that model still exists, otherwise the default. */
  modelFor(saved: ModelRef | undefined): ModelRef | undefined;
  /** The thinking level for `model`: `'off'` when the model does not reason, `saved` when given, otherwise the model's configured default (`'medium'`). */
  thinkingFor(model: ModelRef | undefined, saved?: ThinkingLevel): ThinkingLevel;
  /** Whether `model` sees images, so a message to it may carry them. */
  seesImages(model: ModelRef | undefined): boolean;
  /** The provider keys in effect. Core-only: never crosses the protocol. */
  keys(): string[];
  /** Called after the owner saves a new configuration, with each `provider/model`'s previous default thinking level. */
  onChange(listener: (previousThinking: ReadonlyMap<string, ThinkingLevel>) => Promise<void>): void;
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
    const listeners: ((previousThinking: ReadonlyMap<string, ThinkingLevel>) => Promise<void>)[] = [];
    const readiness = (): AgentReadiness => closed ? 'unavailable' : current.readiness;
    const conversations = () => ctx.use('conversations');
    const settings = () => ({ model: file.status(), modelSource: file.source() });

    /** Reach a provider before saving it; the stored key is used when the window sends none. */
    async function probe(input: ModelProbeInput, operation: 'model_discover' | 'model_test') {
      const apiKey = file.keyFor(input.provider, input.baseUrl, input.api, input.apiKey);
      if (!apiKey) throw new ModelProbeError('key_required');
      return probeModel({ ...input, apiKey }, operation);
    }

    const seesImages = (ref: ModelRef | undefined) => Boolean(ref && current.models.getModel(ref.provider, ref.modelId)?.input.includes('image'));
    const thinkingFor = (ref: ModelRef | undefined, saved?: ThinkingLevel): ThinkingLevel => {
      const resolved = ref && current.models.getModel(ref.provider, ref.modelId);
      if (!resolved?.reasoning) return 'off';
      return saved ?? current.thinking.get(`${resolved.provider}/${resolved.id}`) ?? 'medium';
    };

    async function composer(conversationId?: string) {
      const models = current.models.getModels().map(item => ({
        id: item.id, label: item.name, provider: item.provider,
        providerName: current.models.getProvider(item.provider)?.name ?? item.provider,
        contextWindow: item.contextWindow, reasoning: item.reasoning,
      }));
      if (!conversationId) {
        return ComposerValueSchema.parse({
          conversationId: null,
          models,
          current: current.model?.modelId ?? null,
          currentProvider: current.model?.provider ?? null,
          thinking: thinkingFor(current.model),
          context: null,
          images: seesImages(current.model),
        });
      }
      const conversation = await conversations().resolve(conversationId);
      const agent = await conversation.agent(context);
      const model = agent.model && current.models.getModel(agent.model.provider, agent.model.modelId);
      const live = await ctx.harness().snapshot(LiveDoc, conversation.id, context);
      const savedThinking = ThinkingLevelSchema.safeParse(agent.thinkingLevel);
      return ComposerValueSchema.parse({
        conversationId,
        models,
        current: agent.model?.modelId ?? null,
        currentProvider: agent.model?.provider ?? null,
        thinking: thinkingFor(agent.model, savedThinking.success ? savedThinking.data : undefined),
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
        completionLimits() {
          const model=current.model && current.models.getModel(current.model.provider,current.model.modelId);
          return readiness() === 'ready' && model ? {contextWindow:model.contextWindow,maxTokens:model.maxTokens} : null;
        },
        async complete({ slot, system, input, maxTokens, timeoutMs, signal, temperature = 0.2, jsonObject = false }) {
          if (readiness() !== 'ready' || !current.model) return undefined;
          const chosen = slot && current.slots[slot];
          const model = (chosen && current.models.getModel(chosen.provider, chosen.modelId)) ?? current.models.getModel(current.model.provider, current.model.modelId);
          if (!model) return undefined;
          const response: { status?: number } = {};
          let result: Awaited<ReturnType<typeof current.models.completeSimple>>;
          const controller = new AbortController();
          const combined = AbortSignal.any([signal, controller.signal]);
          let timer: ReturnType<typeof setTimeout> | undefined;
          let onAbort: (() => void) | undefined;
          try {
            signal.throwIfAborted();
            const stopped = new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(combined.reason);
              combined.addEventListener('abort', onAbort, { once: true });
              timer = setTimeout(() => controller.abort(new CompletionTimeoutError()), timeoutMs);
            });
            const consume = completionResponse.run(response, async () => {
              const stream = current.models.streamSimple(model, { systemPrompt: system, messages: [{ role: 'user', content: input, timestamp: 0 }] }, { signal: combined, maxTokens: Math.min(maxTokens, model.maxTokens), temperature, timeoutMs, maxRetries: 0, ...(jsonObject && model.api === 'openai-completions' ? { onPayload: (payload: unknown) => ({ ...(payload as object), response_format: { type: 'json_object' } }) } : {}) });
              let whitespace = 0;
              for await (const event of stream) {
                combined.throwIfAborted();
                if (event.type !== 'text_delta') continue;
                for (const character of event.delta) {
                  whitespace = /\s/u.test(character) ? whitespace + 1 : 0;
                  if (whitespace > 1000) {
                    const error = new CompletionWhitespaceError();
                    controller.abort(error);
                    throw error;
                  }
                }
              }
              return stream.result();
            });
            result = await Promise.race([consume, stopped]);
          } catch (error) {
            signal.throwIfAborted();
            if (controller.signal.aborted) throw controller.signal.reason;
            if (response.status !== undefined && response.status >= 400) throw new CompletionHttpError(response.status);
            throw error;
          } finally {
            clearTimeout(timer);
            if (onAbort) combined.removeEventListener('abort', onAbort);
          }
          signal.throwIfAborted();
          if (result.stopReason !== 'stop' && response.status !== undefined && response.status >= 400) throw new CompletionHttpError(response.status);
          if (result.stopReason === 'length') throw new CompletionLengthError();
          if (result.stopReason !== 'stop') throw new Error(result.errorMessage ?? `the model stopped with ${result.stopReason}`);
          return result.content.map(block => block.type === 'text' ? block.text : '').join('');
        },
        embeddingModel() {
          const target=closed?undefined:file.embedding();
          return target?{fingerprint:createHash('sha256').update(JSON.stringify([target.url,target.modelId,target.dimensions])).digest('hex'),dimensions:target.dimensions}:null;
        },
        async embed(texts, signal) {
          const target = closed ? undefined : file.embedding();
          return target ? embed(target, texts, signal) : null;
        },
        modelFor: saved => saved && current.models.getModel(saved.provider, saved.modelId) ? saved : current.model,
        thinkingFor,
        seesImages,
        keys: () => file.keys(),
        onChange: listener => { listeners.push(listener); },
      } satisfies ModelsApi,
      methods: serve(models, {
        readiness: async () => readiness(),
        settings: async () => settings(),
        async save(input) {
          const previousThinking = new Map(current.thinking);
          current = await file.save(input);
          for (const listener of listeners) await listener(previousThinking);
          return settings();
        },
        discover: input => probe(input, 'model_discover'),
        test: async input => { await probe(input, 'model_test'); return null; },
        composer: ({ conversationId }) => composer(conversationId),
        async choose({ conversationId, modelId, provider, thinking }) {
          const conversation = await conversations().resolve(conversationId);
          const model = provider ? current.models.getModel(provider, modelId) : current.models.getModels().find(item => item.id === modelId);
          if (!model) throw new ModuleError('unknown_model');
          const ref = { provider: model.provider, modelId: model.id };
          await conversation.configure({ model: ref, thinkingLevel: thinkingFor(ref, thinking) }, context);
          return composer(conversationId);
        },
        async thinking({ conversationId, thinking }) {
          const conversation = await conversations().resolve(conversationId);
          const agent = await conversation.agent(context);
          await conversation.configure({ thinkingLevel: thinkingFor(agent.model, thinking) }, context);
          return composer(conversationId);
        },
      }),
      start() { ctx.harness().subscribeClose(() => { closed = true; }); },
    };
  });
}
