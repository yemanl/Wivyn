import { z } from 'zod';

export const ACTION_LIMITS = { bytes: 8_192, previewBytes: 48_000, proposals: 128, lifetimeMs: 10 * 60_000 } as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().max(ACTION_LIMITS.bytes);
export const ActionInputSchema = z.strictObject({
  operation: z.enum(['create_text', 'replace_text']), path: z.string().min(1).max(512), content: text,
});
export const ActionBaselineSchema = z.strictObject({ digest, identity: z.string().max(100), version: z.string().max(200), mode: z.number().int() }).nullable();
export const ActionProposalSchema = z.strictObject({
  schemaVersion: z.literal(1), proposalId: z.uuid(), conversationId: z.uuid(),
  operation: z.enum(['create_text', 'replace_text']), workspaceIdentity: z.string().min(1).max(4_096),
  path: z.string().min(1).max(512), parentIdentity: z.string().max(100), baseline: ActionBaselineSchema,
  content: text, proposedDigest: digest,
  preview: z.strictObject({ before: text.nullable(), after: text, diff: z.string().max(ACTION_LIMITS.previewBytes) }),
  previewDigest: digest, createdAt: z.number().int().nonnegative(), expiresAt: z.number().int().nonnegative(), proposalDigest: digest,
});
export const ActionDecisionSchema = z.strictObject({
  schemaVersion: z.literal(1), proposalId: z.uuid(), conversationId: z.uuid(), proposalDigest: digest,
  decision: z.enum(['approve', 'deny']),
});
/** Private owner re-confirmation of one already-approved immutable proposal. Never model/HTTP input. */
export const ActionResumeSchema = z.strictObject({
  schemaVersion: z.literal(1), proposalId: z.uuid(), conversationId: z.uuid(), proposalDigest: digest,
});
export const ActionStatusSchema = z.enum(['proposed', 'approved', 'executing', 'applied', 'denied', 'stale', 'uncertain', 'failed']);
export const ActionResultSchema = z.strictObject({
  proposal: ActionProposalSchema, status: ActionStatusSchema,
  reason: z.enum(['none', 'user_denied', 'expired', 'target_changed', 'policy_denied', 'interrupted', 'io_failure', 'observed_after_restart']),
});
export type ActionInput = z.infer<typeof ActionInputSchema>;
export type ActionProposal = z.infer<typeof ActionProposalSchema>;
export type ActionDecision = z.infer<typeof ActionDecisionSchema>;
export type ActionResume = z.infer<typeof ActionResumeSchema>;
export type ActionResult = z.infer<typeof ActionResultSchema>;
/** This port belongs only on validated private Desktop IPC, never model or HTTP input. */
export interface ActionReviewPort {
  list(conversationId: string): Promise<ActionResult[]>;
  get(proposalId: string, conversationId: string): Promise<ActionResult>;
  decide(input: ActionDecision): Promise<ActionResult>;
  /** Explicit owner re-confirmation for an approved record whose execution never started. */
  resume(input: ActionResume): Promise<ActionResult>;
}
