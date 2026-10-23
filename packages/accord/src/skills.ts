import { z } from 'zod';

// Conservative ASCII subset of Agent Skills names; directory and metadata must match.
export const SkillNameSchema = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const SkillIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const SkillMetadataSchema = z.strictObject({
  id: SkillIdSchema, name: SkillNameSchema, description: z.string().min(1).max(1024).refine(value => value.trim().length > 0),
  path: z.string().max(73).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md$/), enabled: z.boolean(),
}).refine(value => value.path === `${value.name}/SKILL.md`);
export const SkillErrorCodeSchema = z.enum([
  'invalid_request', 'invalid_metadata', 'unsupported_metadata', 'duplicate_skill', 'path_denied',
  'root_changed', 'skill_changed', 'skill_unavailable', 'skill_disabled', 'limit_exceeded',
  'not_utf8_text', 'settings_unavailable', 'cancelled',
]);
export type SkillErrorCode = z.infer<typeof SkillErrorCodeSchema>;
export const SkillDiscoverySchema = z.strictObject({
  schemaVersion: z.literal(1), skills: z.array(SkillMetadataSchema).max(32),
  errors: z.array(z.strictObject({ code: SkillErrorCodeSchema, entry: z.number().int().min(0).max(128) })).max(16),
  truncated: z.boolean(),
}).refine(value => new Set(value.skills.map(skill => skill.id)).size === value.skills.length && new Set(value.skills.map(skill => skill.name)).size === value.skills.length);
export const SkillInstructionsSchema = z.strictObject({
  schemaVersion: z.literal(1), untrusted: z.literal(true), skill: SkillMetadataSchema,
  instructions: z.string().max(16384),
});
export type SkillMetadata = z.infer<typeof SkillMetadataSchema>;
export type SkillDiscovery = z.infer<typeof SkillDiscoverySchema>;
export type SkillInstructions = z.infer<typeof SkillInstructionsSchema>;
export interface SkillsReadPort {
  list(signal?: AbortSignal): Promise<SkillDiscovery>;
  read(id: string, signal?: AbortSignal): Promise<SkillInstructions>;
}
