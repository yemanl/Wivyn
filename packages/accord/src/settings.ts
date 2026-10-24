import { z } from 'zod';

export const ModelInputSchema = z.strictObject({
  provider: z.string().trim().min(1).max(100),
  baseUrl: z.url().max(2048).refine(value => { const url = new URL(value); return !url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)); }),
  modelId: z.string().trim().min(1).max(200),
  modelIds: z.array(z.string().trim().min(1).max(200)).max(63).optional(),
  apiKey: z.string().min(1).max(4096).optional(),
});
export type ModelInput = z.infer<typeof ModelInputSchema>;
export const ModelStatusSchema = ModelInputSchema.omit({ apiKey: true }).extend({ configured: z.boolean() }).nullable();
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
  test(input: ModelInput): Promise<void>;
  get(): Promise<SettingsValue>;
  model(input: ModelInput): Promise<SettingsValue>;
  skill(name: string): Promise<z.infer<typeof FileSkillSchema>>;
}
