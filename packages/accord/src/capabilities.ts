import { z } from 'zod';
import { ActionDecisionSchema, ActionResultSchema, ActionResumeSchema } from './actions.js';
import { SkillDiscoverySchema, SkillIdSchema, type SkillInstructions } from './skills.js';
import { ActivityEventSchema, ACTIVITY_LIMITS } from './activity.js';

export const MAX_CAPABILITY_BYTES = 16_000_000;
const envelope = { schemaVersion: z.literal(5), id: z.uuid() };
const conversation = z.strictObject({ conversationId: z.uuid() });
const attachment = z.strictObject({ streamId: z.uuid() });
export const CapabilityRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...envelope, operation: z.literal('actions_list'), input: conversation }),
  z.strictObject({ ...envelope, operation: z.literal('action_decide'), input: ActionDecisionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('action_resume'), input: ActionResumeSchema }),
  z.strictObject({ ...envelope, operation: z.literal('skills_list'), input: z.strictObject({}) }),
  z.strictObject({ ...envelope, operation: z.literal('skill_set'), input: z.strictObject({ id: SkillIdSchema, enabled: z.boolean() }) }),
  z.strictObject({ ...envelope, operation: z.literal('activity_attach'), input: conversation }),
  z.strictObject({ ...envelope, operation: z.literal('activity_poll'), input: attachment }),
  z.strictObject({ ...envelope, operation: z.literal('activity_detach'), input: attachment }),
]);
export const CapabilityReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('actions_list'), value: z.array(ActionResultSchema).max(128) }),
  z.strictObject({ ...envelope, kind: z.literal('action_decide'), value: ActionResultSchema }),
  z.strictObject({ ...envelope, kind: z.literal('action_resume'), value: ActionResultSchema }),
  z.strictObject({ ...envelope, kind: z.literal('skills_list'), value: SkillDiscoverySchema }),
  z.strictObject({ ...envelope, kind: z.literal('skill_set'), value: SkillDiscoverySchema }),
  z.strictObject({ ...envelope, kind: z.literal('activity_attach'), value: z.strictObject({ streamId: z.uuid() }) }),
  z.strictObject({ ...envelope, kind: z.literal('activity_poll'), value: z.array(ActivityEventSchema).max(ACTIVITY_LIMITS.bufferedEvents) }),
  z.strictObject({ ...envelope, kind: z.literal('activity_detach'), value: z.null() }),
  z.strictObject({ ...envelope, kind: z.literal('error'), code: z.enum(['invalid_request', 'capability_unavailable']) }),
]);
export type CapabilityRequest = z.infer<typeof CapabilityRequestSchema>;
export type CapabilityReply = z.infer<typeof CapabilityReplySchema>;
export interface CapabilityBridge {
  actions(conversationId: string): Promise<Extract<CapabilityReply, { kind: 'actions_list' }>['value']>;
  decide(input: z.infer<typeof ActionDecisionSchema>): Promise<z.infer<typeof ActionResultSchema>>;
  resume(input: z.infer<typeof ActionResumeSchema>): Promise<z.infer<typeof ActionResultSchema>>;
  readSkill(id: string): Promise<SkillInstructions>;
  skills(): Promise<z.infer<typeof SkillDiscoverySchema>>;
  setSkill(id: string, enabled: boolean): Promise<z.infer<typeof SkillDiscoverySchema>>;
  attach(conversationId: string): Promise<{ streamId: string }>;
  poll(streamId: string): Promise<z.infer<typeof ActivityEventSchema>[]>;
  detach(streamId: string): Promise<null>;
}
