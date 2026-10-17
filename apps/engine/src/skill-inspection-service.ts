import { SkillInstructionsRequestSchema, validateSkillInstructionsReply } from '@wivyn/contracts';
import type { CapabilityBridge, SkillInstructionsReply } from '@wivyn/contracts';

/** Private worker delegation only; no tool invocation or model submission. */
export async function skillInstructionsRequest(client: Pick<CapabilityBridge, 'readSkill'> | undefined, input: unknown): Promise<SkillInstructionsReply> {
  const request = SkillInstructionsRequestSchema.parse(input);
  const base = { schemaVersion: 9 as const, id: request.id };
  if (!client) return { ...base, kind: 'error', code: 'runtime_unavailable' };
  try {
    const value = await client.readSkill(request.input.id);
    return validateSkillInstructionsReply({ ...base, kind: 'skill_instructions_get', value }, request);
  } catch { return { ...base, kind: 'error', code: 'skill_unavailable' }; }
}
