import { createHash } from 'node:crypto';
import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import { LiveDoc } from '@earendil-works/pi-durable';
import {
  ComposerValueSchema,
  models,
  resolveThinkingLevel,
  serve,
  ModuleError,
  ThinkingLevelSchema,
  type AgentReadiness,
  type GatewayModel,
  type ModelProbeInput,
  type ModelSlot,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineModule, type ModuleFactory } from '../../runtime/module.js';
import { GATEWAY, isLoopbackHttpEndpoint, normalizedEndpoint, openConfigFile } from './configuration.js';
import { compactionSettingsFor, contextUsage } from './context.js';
import { embed } from './embedding.js';
import {
  CompletionLengthError,
  CompletionHttpError,
  CompletionTimeoutError,
  CompletionWhitespaceError,
  completionResponse,
} from './completion.js';
import { detectLocalMagpieGateway, ModelProbeError, probeModel } from './probe.js';

type ModelRef = { provider: string; modelId: string };

/** One request to a model outside any conversation. */
export type CompletionRequest = {
  /** The slot whose model answers; the default model when the slot has none, or none that still exists. */
  slot?: ModelSlot;
  system: string;
  /** The one user message. Untrusted text goes inside JSON in it, and the system prompt says so. */
  input: string;
  /** Optional output token ceiling. Omit to use the model's own `maxTokens`. */
  maxTokens?: number;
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
   * or undefined while no model is ready. Uses `model.maxTokens` when `maxTokens` is omitted, or caps it at the
   * model's limit when given. A request that fails or does not finish throws. It is not retried.
   */
  complete(request: CompletionRequest): Promise<string | undefined>;
  completionLimits(slot?: ModelSlot): { contextWindow: number; maxTokens: number } | null;
  /** Context window of `saved` (falling back to the default model), or null when unavailable. */
  contextWindowFor(saved: ModelRef | undefined): number | null;
  /**
   * One vector per text from the Embedding model in `config.json`, or null when none is configured or it cannot be
   * called (no key when remote or not OpenAI-compatible). A request that fails throws.
   */
  embed(texts: readonly string[], signal: AbortSignal): Promise<number[][] | null>;
  embeddingModel(): { fingerprint: string; dimensions: number } | null;
  /** The model a conversation should use: its saved choice while that model still exists, otherwise the default. */
  modelFor(saved: ModelRef | undefined): ModelRef | undefined;
  /** Strictly resolve any configured model by its stable ID in the user's configuration; undefined when unknown/unavailable. */
  resolveConfiguredModel(modelId: string): (ModelRef & { api: string }) | undefined;
  /** Return provider/model/api metadata for a resolved model ref, or undefined if unavailable. */
  modelMetadata(ref: ModelRef | undefined): (ModelRef & { api: string }) | undefined;
  /** Strictly resolve a configured ModelSlot if set and still present in the gateway; returns undefined otherwise. */
  slotModel(slot: ModelSlot): ModelRef | undefined;
  /** The thinking level for `model`: `'off'` when the model does not reason, `saved` when given, otherwise the model's configured default (`'medium'`). */
  thinkingFor(model: ModelRef | undefined, saved?: ThinkingLevel): ThinkingLevel;
  /** Whether `model` sees images, so a message to it may carry them. */
  seesImages(model: ModelRef | undefined): boolean;
  /** The gateway keys in effect. Core-only: never crosses the protocol. */
  keys(): string[];
  /** Called after the owner saves a new configuration or background sync updates models. */
  onChange(listener: (previousThinking: ReadonlyMap<string, ThinkingLevel>) => Promise<void>): void;
  /** Resolves once the startup background catalog refresh has finished. */
  backgroundSyncSettled(): Promise<void>;
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    models: ModelsApi;
  }
}

/**
 * Models: the gateway Wivyn calls, the default model, compaction, and each conversation's model. The configuration is
 * `~/.wivyn/config.json`, or the gateway in the environment until that file exists.
 */
export function modelsModule({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}): ModuleFactory {
  return defineModule(async ctx => {
    const file = await openConfigFile(ctx.home, env);
    let current = file.configuration();
    let closed = false;
    let backgroundSync: Promise<void> = Promise.resolve();
    const listeners: ((previousThinking: ReadonlyMap<string, ThinkingLevel>) => Promise<void>)[] = [];
    const readiness = (): AgentReadiness => (closed ? 'unavailable' : current.readiness);
    const conversations = () => ctx.use('conversations');
    const settings = () => ({ model: file.status(), modelSource: file.source() });

    function previousModelsFor(input: ModelProbeInput): readonly GatewayModel[] {
      if (file.source() !== 'file') return [];
      const saved = file.currentInput();
      if (!saved) return [];
      const savedApi = saved.gateway.api ?? 'openai-completions';
      const requestedApi = input.api ?? 'openai-completions';
      if (
        savedApi !== requestedApi ||
        normalizedEndpoint(saved.gateway.baseUrl, savedApi) !== normalizedEndpoint(input.baseUrl, requestedApi)
      ) {
        return [];
      }
      return saved.gateway.models;
    }

    /** Reach a gateway before saving it; the stored key is used when the window sends none. */
    async function probe(input: ModelProbeInput, operation: 'model_sync' | 'model_test') {
      const apiKey = file.keyFor(input.baseUrl, input.api, input.apiKey);
      if (!apiKey && !isLoopbackHttpEndpoint(input.baseUrl)) throw new ModelProbeError('key_required');
      return probeModel(
        { ...input, ...(apiKey ? { apiKey } : {}) },
        operation,
        undefined,
        operation === 'model_sync' ? () => previousModelsFor(input) : [],
      );
    }

    const resolveModel = (ref: ModelRef | undefined) =>
      ref
        ? (current.models.getModel(ref.provider, ref.modelId) ??
          current.models.getModel(GATEWAY, ref.modelId))
        : undefined;

    const seesImages = (ref: ModelRef | undefined) => Boolean(resolveModel(ref)?.input.includes('image'));
    const thinkingFor = (ref: ModelRef | undefined, saved?: ThinkingLevel): ThinkingLevel => {
      const resolved = resolveModel(ref);
      if (!resolved?.reasoning) return 'off';
      const key = `${resolved.provider}/${resolved.id}`;
      const levels = current.thinkingLevels.get(key);
      return resolveThinkingLevel(saved ?? current.thinking.get(key), levels);
    };

    const resolveForSlot = (slot: ModelSlot | undefined) => {
      const chosenId = slot ? current.slots[slot] : undefined;
      return (
        (chosenId ? current.models.getModel(GATEWAY, chosenId) : undefined) ??
        (current.model ? current.models.getModel(current.model.provider, current.model.modelId) : undefined)
      );
    };

    async function composer(conversationId?: string) {
      const modelsList = current.models.getModels().map(item => {
        const thinkingLevels = current.thinkingLevels.get(`${item.provider}/${item.id}`);
        return {
          id: item.id,
          label: item.name,
          provider: item.provider,
          providerName: current.groups.get(item.id) ?? current.gatewayName,
          contextWindow: item.contextWindow,
          reasoning: item.reasoning,
          ...(thinkingLevels ? { thinkingLevels: [...thinkingLevels] } : {}),
        };
      });
      if (!conversationId) {
        return ComposerValueSchema.parse({
          conversationId: null,
          models: modelsList,
          current: current.model?.modelId ?? null,
          currentProvider: current.model?.provider ?? null,
          thinking: thinkingFor(current.model),
          context: null,
          images: seesImages(current.model),
        });
      }
      const conversation = await conversations().resolve(conversationId);
      const agent = await conversation.agent(context);
      const model = resolveModel(agent.model);
      const live = await ctx.harness().snapshot(LiveDoc, conversation.id, context);
      const savedThinking = ThinkingLevelSchema.safeParse(agent.thinkingLevel);
      const selected = model ? { provider: model.provider, modelId: model.id } : agent.model;
      return ComposerValueSchema.parse({
        conversationId,
        models: modelsList,
        current: selected?.modelId ?? null,
        currentProvider: selected?.provider ?? null,
        thinking: thinkingFor(selected, savedThinking.success ? savedThinking.data : undefined),
        context: model
          ? contextUsage(
              await conversation.context(context),
              model.contextWindow,
              Boolean(live?.compactions?.length),
              current.compaction,
            )
          : null,
        images: seesImages(selected),
      });
    }

    async function syncConfiguredGatewayInBackground() {
      if (closed || file.source() !== 'file') return;
      const saved = file.currentInput();
      if (!saved) return;
      try {
        const synced = await probeModel(
          {
            api: saved.gateway.api,
            baseUrl: saved.gateway.baseUrl,
            modelId: '',
            ...(saved.gateway.apiKey ? { apiKey: saved.gateway.apiKey } : {}),
          },
          'model_sync',
          2_500,
          saved.gateway.models,
        );
        if (closed || synced.length === 0 || file.currentInput() !== saved) return;
        const excluded = new Set(saved.gateway.excludedModels ?? []);
        const filtered = synced.filter(m => !excluded.has(m.id));
        if (filtered.length === 0) return;
        if (JSON.stringify(filtered) === JSON.stringify(saved.gateway.models)) return;
        const defaultModel = filtered.some(m => m.id === saved.defaultModel)
          ? saved.defaultModel
          : filtered[0]!.id;
        const previousThinking = new Map(current.thinking);
        const updated = await file.saveIfCurrent(saved, {
          ...saved,
          gateway: { ...saved.gateway, models: filtered },
          defaultModel,
        });
        if (!updated || closed) return;
        current = updated;
        for (const listener of listeners) await listener(previousThinking);
      } catch {
        // Gateway may be offline or restarting; keep cached models from config.json.
      }
    }

    return {
      name: 'models',
      description: "Model gateway, the default model and each conversation's model.",
      provides: {
        models: () => current.models,
        settings: () => ({ compaction: compactionSettingsFor(current.models, current.compaction) }),
      },
      api: {
        readiness,
        completionLimits(slot?: ModelSlot) {
          const model = resolveForSlot(slot);
          return readiness() === 'ready' && model
            ? { contextWindow: model.contextWindow, maxTokens: model.maxTokens }
            : null;
        },
        contextWindowFor(saved) {
          if (readiness() !== 'ready') return null;
          const model = resolveModel(saved) ?? resolveForSlot(undefined);
          return model ? model.contextWindow : null;
        },
        async complete({
          slot,
          system,
          input,
          maxTokens,
          timeoutMs,
          signal,
          temperature = 0.2,
          jsonObject = false,
        }) {
          if (readiness() !== 'ready' || !current.model) return undefined;
          const model = resolveForSlot(slot);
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
              const stream = current.models.streamSimple(
                model,
                { systemPrompt: system, messages: [{ role: 'user', content: input, timestamp: 0 }] },
                {
                  signal: combined,
                  maxTokens: maxTokens === undefined ? model.maxTokens : Math.min(maxTokens, model.maxTokens),
                  temperature,
                  timeoutMs,
                  maxRetries: 0,
                  ...(jsonObject && model.api === 'openai-completions'
                    ? {
                        onPayload: (payload: unknown) => ({
                          ...(payload as object),
                          response_format: { type: 'json_object' },
                        }),
                      }
                    : {}),
                },
              );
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
            if (response.status !== undefined && response.status >= 400)
              throw new CompletionHttpError(response.status);
            throw error;
          } finally {
            clearTimeout(timer);
            if (onAbort) combined.removeEventListener('abort', onAbort);
          }
          signal.throwIfAborted();
          if (result.stopReason !== 'stop' && response.status !== undefined && response.status >= 400)
            throw new CompletionHttpError(response.status);
          if (result.stopReason === 'length') throw new CompletionLengthError();
          if (result.stopReason !== 'stop')
            throw new Error(result.errorMessage ?? `the model stopped with ${result.stopReason}`);
          return result.content.map(block => (block.type === 'text' ? block.text : '')).join('');
        },
        embeddingModel() {
          const target = closed ? undefined : file.embedding();
          return target
            ? {
                fingerprint: createHash('sha256')
                  .update(JSON.stringify([target.url, target.modelId, target.dimensions]))
                  .digest('hex'),
                dimensions: target.dimensions,
              }
            : null;
        },
        async embed(texts, signal) {
          const target = closed ? undefined : file.embedding();
          return target ? embed(target, texts, signal) : null;
        },
        modelFor: saved => {
          const resolved = resolveModel(saved);
          return resolved ? { provider: resolved.provider, modelId: resolved.id } : current.model;
        },
        resolveConfiguredModel(modelId: string) {
          const trimmed = modelId.trim();
          if (!trimmed) return undefined;
          const direct = current.models.getModel(GATEWAY, trimmed);
          if (direct) return { provider: direct.provider, modelId: direct.id, api: direct.api };
          const anyMatch = current.models.getModels().find(m => m.id === trimmed);
          return anyMatch ? { provider: anyMatch.provider, modelId: anyMatch.id, api: anyMatch.api } : undefined;
        },
        modelMetadata(ref) {
          const resolved = resolveModel(ref);
          return resolved ? { provider: resolved.provider, modelId: resolved.id, api: resolved.api } : undefined;
        },
        slotModel(slot: ModelSlot) {
          const chosenId = current.slots[slot];
          if (!chosenId) return undefined;
          const resolved = current.models.getModel(GATEWAY, chosenId);
          return resolved ? { provider: resolved.provider, modelId: resolved.id } : undefined;
        },
        thinkingFor,
        seesImages,
        keys: () => file.keys(),
        onChange: listener => {
          listeners.push(listener);
        },
        backgroundSyncSettled: () => backgroundSync,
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
        sync: input => probe(input, 'model_sync'),
        detect: () => detectLocalMagpieGateway(env),
        test: async input => {
          await probe(input, 'model_test');
          return null;
        },
        composer: ({ conversationId }) => composer(conversationId),
        async choose({ conversationId, modelId, provider, thinking }) {
          const conversation = await conversations().resolve(conversationId);
          const model = resolveModel({ provider: provider ?? GATEWAY, modelId });
          if (!model) throw new ModuleError('unknown_model');
          const ref = { provider: model.provider, modelId: model.id };
          await conversation.configure({ model: ref, thinkingLevel: thinkingFor(ref, thinking) as ModelThinkingLevel }, context);
          return composer(conversationId);
        },
        async thinking({ conversationId, thinking }) {
          const conversation = await conversations().resolve(conversationId);
          const agent = await conversation.agent(context);
          await conversation.configure({ thinkingLevel: thinkingFor(agent.model, thinking) as ModelThinkingLevel }, context);
          return composer(conversationId);
        },
      }),
      start() {
        ctx.harness().subscribeClose(() => {
          closed = true;
        });
        backgroundSync = syncConfiguredGatewayInBackground();
      },
    };
  });
}
