import { z } from 'zod';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Context } from '@earendil-works/chord';
import { defineDoc } from '@earendil-works/pi-durable';
import type { Harness } from '@earendil-works/pi-durable';
import { SkillIdSchema } from '@wivyn/accord';
import { fail } from './metadata.js';

const SettingsSchema = z.strictObject({
  schemaVersion: z.literal(1), enabled: z.array(SkillIdSchema).max(32),
}).refine(value => new Set(value.enabled).size === value.enabled.length);
export type SkillSettings = z.infer<typeof SettingsSchema>;
/** One Engine-owned loader per port. save resolves only after durable commit. */
export interface SkillSettingsPort {
  load(): Promise<unknown>;
  save(settings: SkillSettings): Promise<void>;
}
export function validateSettings(value: unknown): SkillSettings {
  const parsed = SettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : fail('settings_unavailable');
}
export const SkillSettingsDoc = defineDoc<SkillSettings>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.skills.settings', version: 1, scope: 'session',
  initial: () => ({ schemaVersion: 1, enabled: [] }),
});
/** Uses the existing Engine Harness, never opens another database. */
export function createSkillSettingsPort(harness: Harness, context: Context = BACKGROUND_CONTEXT): SkillSettingsPort {
  return {
    async load() { return validateSettings(await harness.snapshot(SkillSettingsDoc, context) ?? SkillSettingsDoc.definition.initial()); },
    async save(input) {
      const settings = validateSettings(input);
      await harness.commit(async tx => {
        const current = await tx.doc(SkillSettingsDoc);
        validateSettings(current);
        current.enabled = settings.enabled;
      }, context);
    },
  };
}
