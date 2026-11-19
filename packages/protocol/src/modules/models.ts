import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { AgentReadinessSchema } from './conversations/schemas.js';

export const ModelBaseUrlSchema = z.url().max(2048).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
});

export const ProviderApiSchema = z.enum([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
]);
export type ProviderApi = z.infer<typeof ProviderApiSchema>;

export const ThinkingLevelSchema = z.enum(['off', 'low', 'medium', 'high', 'max']);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

export const ConfiguredModelSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000),
  maxTokens: z.number().int().min(256).max(256_000),
  reasoning: z.boolean().default(false),
  /** Default thinking level when a conversation picks this reasoning model. */
  thinking: ThinkingLevelSchema.optional(),
  /** The model sees images, so a message may carry them. */
  images: z.boolean().default(false),
}).refine(value => value.maxTokens < value.contextWindow);
export type ConfiguredModel = z.infer<typeof ConfiguredModelSchema>;

const ProviderBaseObjectSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  name: z.string().trim().min(1).max(100),
  api: ProviderApiSchema.optional(),
  baseUrl: ModelBaseUrlSchema,
  enabled: z.boolean().default(true),
  apiKey: z.string().min(1).max(4096).optional(),
  models: z.array(ConfiguredModelSchema).max(64),
});
const refineProvider = <T extends { enabled: boolean; models: { id: string }[] }>(value: T, ctx: z.RefinementCtx) => {
  if (new Set(value.models.map(item => item.id)).size !== value.models.length) ctx.addIssue({ code: 'custom', message: 'Duplicate model id' });
  if (value.enabled && value.models.length === 0) ctx.addIssue({ code: 'custom', message: 'Enabled provider requires a model' });
};
export const ProviderInputSchema = ProviderBaseObjectSchema.superRefine(refineProvider);
export type ProviderInput = z.infer<typeof ProviderInputSchema>;

export const ProviderStatusSchema = ProviderBaseObjectSchema.omit({ apiKey: true }).extend({ api: ProviderApiSchema.default('openai-completions'), configured: z.boolean() }).superRefine(refineProvider);
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

export const CompactionPreferenceSchema = z.strictObject({
  enabled: z.boolean().default(true),
  thresholdPercent: z.union([z.literal(75), z.literal(85), z.literal(90)]).default(85),
});
export type CompactionPreference = z.infer<typeof CompactionPreferenceSchema>;

export const DefaultModelRefSchema = z.strictObject({
  provider: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  modelId: z.string().trim().min(1).max(200),
});

/**
 * The model each slot uses, for a Module that calls a model of its own (`title` names conversations). A slot left out,
 * or naming a model that is no longer there, uses the default model. Only slots with a caller are listed.
 */
export const ModelSlotsSchema = z.strictObject({
  title: DefaultModelRefSchema.optional(),
  mind: DefaultModelRefSchema.optional(),
});
export type ModelSlots = z.infer<typeof ModelSlotsSchema>;
export type ModelSlot = keyof ModelSlots;

/**
 * The Embedding model: one model of a configured provider, reached at that provider's OpenAI-compatible
 * `/embeddings`, and the length of the vectors it returns.
 */
export const EmbeddingModelSchema = z.strictObject({
  provider: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  modelId: z.string().trim().min(1).max(200),
  dimensions: z.number().int().min(1).max(16_384),
});
export type EmbeddingModel = z.infer<typeof EmbeddingModelSchema>;

export const ModelInputSchema = z.strictObject({
  providers: z.array(ProviderInputSchema).min(1).max(16),
  defaultModel: DefaultModelRefSchema,
  compaction: CompactionPreferenceSchema.default({ enabled: true, thresholdPercent: 85 }),
  slots: ModelSlotsSchema.optional(),
  embedding: EmbeddingModelSchema.optional(),
}).superRefine((value, ctx) => {
  if (new Set(value.providers.map(item => item.id)).size !== value.providers.length) ctx.addIssue({ code: 'custom', message: 'Duplicate provider id' });
  const target = value.providers.find(item => item.id === value.defaultModel.provider && item.enabled);
  if (!target?.models.some(item => item.id === value.defaultModel.modelId)) ctx.addIssue({ code: 'custom', message: 'Default model must be enabled' });
});
export type ModelInput = z.infer<typeof ModelInputSchema>;

export const ModelStatusSchema = z.strictObject({
  providers: z.array(ProviderStatusSchema).min(1).max(16),
  defaultModel: DefaultModelRefSchema,
  compaction: CompactionPreferenceSchema,
  slots: ModelSlotsSchema.optional(),
  embedding: EmbeddingModelSchema.optional(),
  configured: z.boolean(),
}).nullable();
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

export function inferModelCapabilities(modelId: string): Pick<ConfiguredModel, 'contextWindow' | 'maxTokens' | 'reasoning' | 'images'> {
  const id = modelId.toLowerCase();
  const reasoning = /(?:^|[-_/])(o1|o3|o4|r1|qwq|reasoner|thinking)(?:$|[-_/.])/i.test(id) || id.includes('deepseek-r1') || id.includes('kimi-k2');
  const images = /(?:^|[-_/.])(vl|vision|4o|4\.1|gpt-5|claude|gemini|pixtral|llava|grok-4|glm-4\.?5?v)(?:$|[-_/.:])/.test(id) || /(?:^|[-_/])(o3|o4)(?:$|[-_/.])/.test(id);
  const contextWindow = id.includes('1m') || id.includes('gemini-2.5') || id.includes('gemini-2.0') || id.includes('gemini-1.5') || id.includes('gpt-4.1') ? 1_000_000
    : id.includes('grok') || id.includes('qwen3-coder') ? 256_000
    : id.includes('claude') || id.includes('o1') || id.includes('o3') || id.includes('o4') || id.includes('codex') || id.includes('200k') ? 200_000
    : id.includes('64k') || id.includes('deepseek') ? 64_000
    : id.includes('32k') || id === 'offline' || id.startsWith('offline-') ? 32_768
    : 128_000;
  const maxTokens = contextWindow <= 32_768 ? 4_096 : reasoning || contextWindow >= 200_000 ? 16_384 : 8_192;
  return { contextWindow, maxTokens, reasoning, images };
}

/** A file Skill; `origin` names the Module that drafted it, and a Skill without one is the owner's. */
export const FileSkillSchema = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000),
  origin: z.string().max(64).optional(),
  path: z.string().max(4096),
  instructions: z.string().max(131072).optional(),
  scope: z.enum(['global', 'project']).optional(),
  commands: z.array(z.string().max(100)).max(64).optional(),
});
export const McpServerSchema = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000),
  status: z.enum(['connected', 'failed']),
  tools: z.number().int().nonnegative().optional(),
  error: z.string().max(500).optional(),
});
/** The model half of Settings; Skills come from Skills. */
export const ModelSettingsSchema = z.strictObject({ model: ModelStatusSchema, modelSource: z.enum(['file', 'environment', 'none']) });
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;
export type FileSkill = z.infer<typeof FileSkillSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;

export const ModelProbeInputSchema = z.strictObject({
  provider: z.string().trim().min(1).max(100),
  api: ProviderApiSchema.optional(),
  baseUrl: ModelBaseUrlSchema,
  modelId: z.string().trim().max(200),
  apiKey: z.string().min(1).max(4096).optional(),
});
export type ModelProbeInput = z.infer<typeof ModelProbeInputSchema>;
export const ModelProbeCodeSchema = z.enum(['auth', 'model', 'url', 'network', 'timeout', 'unsupported', 'invalid_response', 'key_required', 'runtime_unavailable']);
export type ModelProbeCode = z.infer<typeof ModelProbeCodeSchema>;

export const ComposerModelSchema = z.strictObject({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  provider: z.string().min(1).max(100),
  providerName: z.string().min(1).max(100).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000).optional(),
  reasoning: z.boolean().optional(),
});
const tokens = z.number().int().nonnegative().safe();
export const ComposerContextSchema = z.strictObject({
  tokens, reportedTokens: tokens.nullable(), estimatedTokens: tokens, limit: tokens.positive(),
  cacheRead: tokens.optional(),
  cacheWrite: tokens.optional(),
  compaction: z.strictObject({ enabled: z.boolean(), blockingAt: z.number().int().safe(), backgroundAt: z.number().int().safe().nullable() }),
  compacting: z.boolean(),
});
export const ComposerValueSchema = z.strictObject({
  conversationId: z.uuid().nullable(),
  models: z.array(ComposerModelSchema).max(256),
  current: z.string().min(1).max(200).nullable(),
  currentProvider: z.string().min(1).max(100).nullable().optional(),
  thinking: ThinkingLevelSchema.optional(),
  context: ComposerContextSchema.nullable(),
  /** Whether the conversation's model sees images, so a message may carry them. */
  images: z.boolean(),
});
export type ComposerValue = z.infer<typeof ComposerValueSchema>;

const conversation = z.strictObject({ conversationId: z.uuid() });

/** Model configuration, probes, readiness and each conversation's model. Probe errors use `ModelProbeCode`. */
export const models = defineContract({
  name: 'models',
  methods: {
    readiness: { input: z.strictObject({}), output: AgentReadinessSchema },
    settings: { input: z.strictObject({}), output: ModelSettingsSchema },
    save: { input: ModelInputSchema, output: ModelSettingsSchema },
    discover: { input: ModelProbeInputSchema, output: z.array(z.string().min(1).max(200)).max(256) },
    test: { input: ModelProbeInputSchema.refine(value => value.modelId.length > 0), output: z.null() },
    composer: { input: z.strictObject({ conversationId: z.uuid().optional() }), output: ComposerValueSchema },
    choose: { input: conversation.extend({ modelId: z.string().min(1).max(200), provider: z.string().min(1).max(100).optional(), thinking: ThinkingLevelSchema.optional() }), output: ComposerValueSchema },
    thinking: { input: conversation.extend({ thinking: ThinkingLevelSchema }), output: ComposerValueSchema },
  },
});
