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

export const THINKING_LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export const ThinkingLevelSchema = z.enum(THINKING_LEVEL_ORDER);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;
export const DEFAULT_THINKING_LEVELS: readonly ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max'];

/** Pick a sensible default thinking level from a model's declared levels (or `'medium'` when unspecified). */
export function defaultThinkingLevel(levels?: readonly ThinkingLevel[]): ThinkingLevel {
  if (!levels || levels.length === 0) return 'medium';
  if (levels.includes('medium')) return 'medium';
  if (levels.includes('high')) return 'high';
  if (levels.includes('low')) return 'low';
  if (levels.includes('minimal')) return 'minimal';
  const nonOff = levels.find(level => level !== 'off');
  return nonOff ?? levels[0]!;
}

/** Resolve a preferred thinking level against a model's supported levels, clamping to the nearest supported stop. */
export function resolveThinkingLevel(preferred: ThinkingLevel | undefined, levels?: readonly ThinkingLevel[]): ThinkingLevel {
  if (!levels || levels.length === 0) return preferred ?? 'medium';
  if (!preferred) return defaultThinkingLevel(levels);
  if (levels.includes(preferred)) return preferred;
  const idx = THINKING_LEVEL_ORDER.indexOf(preferred);
  for (let i = idx + 1; i < THINKING_LEVEL_ORDER.length; i++) {
    const candidate = THINKING_LEVEL_ORDER[i]!;
    if (levels.includes(candidate)) return candidate;
  }
  for (let i = idx - 1; i >= 0; i--) {
    const candidate = THINKING_LEVEL_ORDER[i]!;
    if (levels.includes(candidate)) return candidate;
  }
  return defaultThinkingLevel(levels);
}

export const GatewayModelSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200).optional(),
  group: z.string().trim().min(1).max(100).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000),
  maxTokens: z.number().int().min(256).max(256_000),
  reasoning: z.boolean().default(false),
  /** Default thinking level when a conversation picks this reasoning model. */
  thinking: ThinkingLevelSchema.optional(),
  /** Thinking levels declared by the upstream gateway for this model, in ascending order. */
  thinkingLevels: z.array(ThinkingLevelSchema).min(1).max(8).optional(),
  /** The model sees images, so a message may carry them. */
  images: z.boolean().default(false),
}).refine(value => value.maxTokens < value.contextWindow);
export type GatewayModel = z.infer<typeof GatewayModelSchema>;

const GatewayBaseObjectSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).default('Magpie'),
  api: ProviderApiSchema.default('openai-completions'),
  baseUrl: ModelBaseUrlSchema,
  apiKey: z.string().min(1).max(4096).optional(),
  models: z.array(GatewayModelSchema).min(1).max(256),
  excludedModels: z.array(z.string().trim().min(1).max(200)).max(256).optional(),
});

const refineGateway = <T extends { models: { id: string }[] }>(value: T, ctx: z.RefinementCtx) => {
  if (new Set(value.models.map(item => item.id)).size !== value.models.length) {
    ctx.addIssue({ code: 'custom', message: 'Duplicate model id' });
  }
};

export const GatewayInputSchema = GatewayBaseObjectSchema.superRefine(refineGateway);
export type GatewayInput = z.infer<typeof GatewayInputSchema>;

export const GatewayStatusSchema = GatewayBaseObjectSchema.omit({ apiKey: true }).extend({
  configured: z.boolean(),
  hasKey: z.boolean(),
}).superRefine(refineGateway);
export type GatewayStatus = z.infer<typeof GatewayStatusSchema>;

export const CompactionPreferenceSchema = z.strictObject({
  enabled: z.boolean().default(true),
  thresholdPercent: z.union([z.literal(75), z.literal(85), z.literal(90)]).default(85),
});
export type CompactionPreference = z.infer<typeof CompactionPreferenceSchema>;

/**
 * The model each slot uses, for a Module that calls a model of its own (`title` names conversations). A slot left out,
 * or naming a model that is no longer there, uses the default model. Only slots with a caller are listed.
 */
export const ModelSlotsSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  mind: z.string().trim().min(1).max(200).optional(),
});
export type ModelSlots = z.infer<typeof ModelSlotsSchema>;
export type ModelSlot = keyof ModelSlots;

/**
 * The Embedding model: one model on the gateway, reached at the gateway's OpenAI-compatible `/embeddings`, and the
 * length of the vectors it returns.
 */
export const EmbeddingModelSchema = z.strictObject({
  modelId: z.string().trim().min(1).max(200),
  dimensions: z.number().int().min(1).max(16_384),
});
export type EmbeddingModel = z.infer<typeof EmbeddingModelSchema>;

export const ModelInputSchema = z.strictObject({
  gateway: GatewayInputSchema,
  defaultModel: z.string().trim().min(1).max(200),
  compaction: CompactionPreferenceSchema.default({ enabled: true, thresholdPercent: 85 }),
  slots: ModelSlotsSchema.optional(),
  embedding: EmbeddingModelSchema.optional(),
}).superRefine((value, ctx) => {
  if (!value.gateway.models.some(item => item.id === value.defaultModel)) {
    ctx.addIssue({ code: 'custom', message: 'Default model must be in gateway models' });
  }
});
export type ModelInput = z.infer<typeof ModelInputSchema>;

export const ModelStatusSchema = z.strictObject({
  gateway: GatewayStatusSchema,
  defaultModel: z.string().trim().min(1).max(200),
  compaction: CompactionPreferenceSchema,
  slots: ModelSlotsSchema.optional(),
  embedding: EmbeddingModelSchema.optional(),
  configured: z.boolean(),
}).nullable();
export type ModelStatus = z.infer<typeof ModelStatusSchema>;

export function inferModelCapabilities(modelId: string): Pick<GatewayModel, 'contextWindow' | 'maxTokens' | 'reasoning' | 'images'> {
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
  plugin: z.string().max(128).optional(),
  icon: z.string().max(65_536).optional(),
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
  plugin: z.string().max(128).optional(),
  icon: z.string().max(65_536).optional(),
});
/** The model half of Settings; Skills come from Skills. */
export const ModelSettingsSchema = z.strictObject({ model: ModelStatusSchema, modelSource: z.enum(['file', 'environment', 'none']) });
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;
export type FileSkill = z.infer<typeof FileSkillSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;

export const ModelProbeInputSchema = z.strictObject({
  api: ProviderApiSchema.optional(),
  baseUrl: ModelBaseUrlSchema,
  modelId: z.string().trim().max(200),
  apiKey: z.string().min(1).max(4096).optional(),
});
export type ModelProbeInput = z.infer<typeof ModelProbeInputSchema>;
export const ModelProbeCodeSchema = z.enum(['auth', 'model', 'url', 'network', 'timeout', 'unsupported', 'invalid_response', 'key_required', 'runtime_unavailable']);
export type ModelProbeCode = z.infer<typeof ModelProbeCodeSchema>;

export const GatewayDetectSchema = z.strictObject({
  baseUrl: ModelBaseUrlSchema,
  name: z.string().trim().min(1).max(100),
  running: z.boolean(),
});
export type GatewayDetect = z.infer<typeof GatewayDetectSchema>;

export const ComposerModelSchema = z.strictObject({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  provider: z.string().min(1).max(100),
  providerName: z.string().min(1).max(100).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000).optional(),
  reasoning: z.boolean().optional(),
  thinkingLevels: z.array(ThinkingLevelSchema).min(1).max(8).optional(),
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

/** Model gateway configuration, model sync, probes, readiness and each conversation's model. Probe errors use `ModelProbeCode`. */
export const models = defineContract({
  name: 'models',
  methods: {
    readiness: { input: z.strictObject({}), output: AgentReadinessSchema },
    settings: { input: z.strictObject({}), output: ModelSettingsSchema },
    save: { input: ModelInputSchema, output: ModelSettingsSchema },
    sync: { input: ModelProbeInputSchema, output: z.array(GatewayModelSchema).max(256) },
    detect: { input: z.strictObject({}), output: GatewayDetectSchema.nullable() },
    test: { input: ModelProbeInputSchema.refine(value => value.modelId.length > 0), output: z.null() },
    composer: { input: z.strictObject({ conversationId: z.uuid().optional() }), output: ComposerValueSchema },
    choose: { input: conversation.extend({ modelId: z.string().min(1).max(200), provider: z.string().min(1).max(100).optional(), thinking: ThinkingLevelSchema.optional() }), output: ComposerValueSchema },
    thinking: { input: conversation.extend({ thinking: ThinkingLevelSchema }), output: ComposerValueSchema },
  },
});
