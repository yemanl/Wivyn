import { z } from 'zod';

export const ModelBaseUrlSchema = z.url().max(2048).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
});

export const ConfiguredModelSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200).optional(),
  contextWindow: z.number().int().min(4_096).max(4_000_000),
  maxTokens: z.number().int().min(256).max(256_000),
  reasoning: z.boolean().default(false),
  /** The model sees images, so a message may carry them. */
  images: z.boolean().default(false),
}).refine(value => value.maxTokens < value.contextWindow);
export type ConfiguredModel = z.infer<typeof ConfiguredModelSchema>;

const ProviderBaseObjectSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  name: z.string().trim().min(1).max(100),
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

export const ProviderStatusSchema = ProviderBaseObjectSchema.omit({ apiKey: true }).extend({ configured: z.boolean() }).superRefine(refineProvider);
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

export const ModelInputSchema = z.strictObject({
  providers: z.array(ProviderInputSchema).min(1).max(16),
  defaultModel: DefaultModelRefSchema,
  compaction: CompactionPreferenceSchema.default({ enabled: true, thresholdPercent: 85 }),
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

/** A file Skill; `origin` names the Vine that drafted it, and a Skill without one is the owner's. */
export const FileSkillSchema = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000),
  origin: z.string().max(64).optional(),
  path: z.string().max(4096),
  instructions: z.string().max(131072).optional(),
  scope: z.enum(['global', 'project']).optional(),
  commands: z.array(z.string().max(100)).max(64).optional(),
});
const PartNameSchema = z.string().min(1).max(256);
/**
 * One Vine Trellis knows: built in, or loaded from `~/.wivyn/extensions`, with what it adds. Only a `loaded` Vine runs;
 * one that is `off` or `failed` adds nothing. `off` says the owner switched it off; a Vine that is off while `off` is
 * false waits for a Vine it `requires`. A Vine is not `switchable` when it is essential, or a user Vine that never
 * loaded. A method that takes `{}` is `bare`: the window can run it without asking for input.
 */
export const VineStatusSchema = z.strictObject({
  name: z.string().max(200), description: z.string().max(2000), source: z.enum(['built-in', 'user']), status: z.enum(['loaded', 'off', 'failed']), error: z.string().max(500).optional(),
  off: z.boolean(), switchable: z.boolean(), requires: z.array(z.string().max(200)).max(32),
  tools: z.array(z.strictObject({ name: PartNameSchema, effect: z.enum(['none', 'files', 'unknown']) })).max(512),
  sections: z.array(PartNameSchema).max(128),
  hooks: z.array(PartNameSchema).max(128),
  methods: z.array(z.strictObject({ name: PartNameSchema, bare: z.boolean() })).max(128),
});
export const McpServerSchema = z.strictObject({ name: z.string().max(200), description: z.string().max(2000), status: z.enum(['connected', 'failed']), error: z.string().max(500).optional() });
/** The model half of Settings; Skills come from Graft and Vines from Trellis. */
export const ModelSettingsSchema = z.strictObject({ model: ModelStatusSchema, modelSource: z.enum(['file', 'environment', 'none']) });
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;
export type FileSkill = z.infer<typeof FileSkillSchema>;
export type VineStatus = z.infer<typeof VineStatusSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
