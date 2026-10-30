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

export function inferModelCapabilities(modelId: string): Pick<ConfiguredModel, 'contextWindow' | 'maxTokens' | 'reasoning'> {
  const id = modelId.toLowerCase();
  const reasoning = /(?:^|[-_/])(o1|o3|o4|r1|qwq|reasoner|thinking)(?:$|[-_/.])/i.test(id) || id.includes('deepseek-r1') || id.includes('kimi-k2');
  const contextWindow = id.includes('1m') || id.includes('gemini-2.5') || id.includes('gemini-2.0') || id.includes('gemini-1.5') || id.includes('gpt-4.1') ? 1_000_000
    : id.includes('grok') || id.includes('qwen3-coder') ? 256_000
    : id.includes('claude') || id.includes('o1') || id.includes('o3') || id.includes('o4') || id.includes('codex') || id.includes('200k') ? 200_000
    : id.includes('64k') || id.includes('deepseek') ? 64_000
    : id.includes('32k') || id === 'offline' || id.startsWith('offline-') ? 32_768
    : 128_000;
  const maxTokens = contextWindow <= 32_768 ? 4_096 : reasoning || contextWindow >= 200_000 ? 16_384 : 8_192;
  return { contextWindow, maxTokens, reasoning };
}

export const FileSkillSchema = z.strictObject({ name: z.string().max(200), description: z.string().max(2000), path: z.string().max(4096), instructions: z.string().max(131072).optional() });
export const VineStatusSchema = z.strictObject({ name: z.string().max(200), description: z.string().max(2000), status: z.enum(['loaded', 'failed', 'connected', 'unconfigured']), error: z.string().max(500).optional() });
export const SettingsValueSchema = z.strictObject({ model: ModelStatusSchema, modelSource: z.enum(['file', 'environment', 'none']), skills: z.array(FileSkillSchema).max(256), vines: z.array(VineStatusSchema).max(256) });
export type SettingsValue = z.infer<typeof SettingsValueSchema>;
export const SettingsRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), operation: z.literal('settings_get') }),
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), operation: z.literal('settings_model'), input: ModelInputSchema }),
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), operation: z.literal('settings_skill'), input: z.strictObject({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) }) }),
]);
export type SettingsRequest = z.infer<typeof SettingsRequestSchema>;
export const SettingsReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), kind: z.literal('settings'), value: SettingsValueSchema }),
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), kind: z.literal('skill'), value: FileSkillSchema }),
  z.strictObject({ schemaVersion: z.literal(17), id: z.uuid(), kind: z.literal('error'), code: z.enum(['invalid_request', 'runtime_unavailable']) }),
]);
export function validateSettingsReply(value: unknown, request: SettingsRequest) {
  if (new TextEncoder().encode(JSON.stringify(value)).length > 1_000_000) throw new Error('runtime_unavailable');
  const reply = SettingsReplySchema.parse(value);
  if (reply.id !== request.id || reply.kind !== 'error' && reply.kind !== (request.operation === 'settings_skill' ? 'skill' : 'settings') || request.operation === 'settings_skill' && reply.kind === 'skill' && reply.value.name !== request.input.name) throw new Error('runtime_unavailable');
  return reply;
}
export interface SettingsBridge {
  discover(input: z.infer<typeof import('./model-probe.js').ModelProbeInputSchema>): Promise<string[]>;
  test(input: z.infer<typeof import('./model-probe.js').ModelProbeInputSchema>): Promise<void>;
  get(): Promise<SettingsValue>;
  model(input: ModelInput): Promise<SettingsValue>;
  skill(name: string): Promise<z.infer<typeof FileSkillSchema>>;
}
