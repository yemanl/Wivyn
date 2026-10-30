import { z } from 'zod';
import { defineDoc, type Harness } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { McpFingerprintSchema, McpIdSchema } from '@wivyn/accord';
import { fail } from './policy.js';

export const McpSettingsSchema = z.strictObject({
  version: z.literal(1),
  servers: z.array(z.strictObject({ id: McpIdSchema, identity: McpFingerprintSchema, enabled: z.boolean(), tools: z.array(McpFingerprintSchema).max(32) })).max(8),
}).refine(v => new Set(v.servers.map(s => s.id)).size === v.servers.length && v.servers.every(s => new Set(s.tools).size === s.tools.length));
export type McpSettings = z.infer<typeof McpSettingsSchema>;
export interface McpSettingsPort {
  load(): Promise<unknown>;
  /** Must resolve only after durable commit; failures are ambiguous and latch service closed. */
  save(value: McpSettings): Promise<void>;
}
export const initialSettings = (): McpSettings => ({ version: 1, servers: [] });
export function validateSettings(value: unknown): McpSettings {
  const parsed = McpSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : fail('settings_unavailable');
}
export const McpSettingsDoc = defineDoc<McpSettings>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100, kind: 'wivyn.mcp.settings', version: 2, scope: 'session', initial: initialSettings,
  migrate(value, version) {
    if (version !== 1) fail('settings_unavailable');
    const parsed = McpSettingsSchema.safeExtend({ privateHistory: z.boolean().optional() }).refine(v => v.privateHistory !== false || v.servers.length === 0).safeParse(value);
    if (!parsed.success) return fail('settings_unavailable');
    const { privateHistory: obsolete, ...state } = parsed.data;
    return state;
  } });
/** Uses the Integrator's existing Engine Harness; never opens SQLite. */
export function createMcpSettingsPort(harness: Harness): McpSettingsPort {
  return {
    async load() { return validateSettings(await harness.snapshot(McpSettingsDoc, ctx) ?? initialSettings()); },
    async save(value) {
      const settings = validateSettings(value);
      await harness.commit(async tx => {
        const doc = await tx.doc(McpSettingsDoc);
        validateSettings(doc);
        doc.servers = settings.servers;
      }, ctx);
    },
  };
}
