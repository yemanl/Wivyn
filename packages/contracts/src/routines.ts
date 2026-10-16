import { z } from 'zod';

export const PROACTIVE_LIMITS = { routines: 64, active: 4, page: 32, permissions: 64, graceMs: 3_600_000, proposalMs: 900_000 } as const;
export const PublicTimeSchema = z.iso.datetime({ precision: 3 });
export const RevisionSchema = z.number().int().positive().safe();
export const ZoneSchema = z.string().min(1).max(80).refine(zone => {
  if (zone.startsWith('+') || zone.startsWith('-')) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}, 'IANA time zone required');
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7)
  .refine(v => v.every((day, i) => i === 0 || day > v[i - 1]!), 'Sorted unique ISO weekdays');
export const RoutineScheduleSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once'), zone: ZoneSchema, at: PublicTimeSchema }),
  z.strictObject({ kind: z.literal('daily'), zone: ZoneSchema, time: localTime }),
  z.strictObject({ kind: z.literal('weekly'), zone: ZoneSchema, time: localTime, weekdays }),
]);
export const ExecutionBudgetSchema = z.strictObject({
  modelRequests: z.number().int().min(1).max(32), toolCalls: z.number().int().min(0).max(128),
  durationMs: z.number().int().min(1_000).max(3_600_000),
});
export const DEFAULT_EXECUTION_BUDGET = { modelRequests: 8, toolCalls: 16, durationMs: 600_000 } as const;
// These are public display/selection IDs resolved by Engine; never opaque permission fingerprints.
export const CapabilitySelectionSchema = z.strictObject({ id: z.uuid(), label: z.string().min(1).max(120) });
export const RoutineDefinitionSchema = z.strictObject({
  conversationId: z.uuid(), title: z.string().trim().min(1).max(120),
  content: z.string().trim().min(1).max(8_000), schedule: RoutineScheduleSchema,
  capabilities: z.array(CapabilitySelectionSchema).max(64).refine(v => new Set(v.map(c => c.id)).size === v.length),
  budget: ExecutionBudgetSchema,
});
export const RoutineProposalSchema = RoutineDefinitionSchema.extend({
  proposalId: z.uuid(), routineId: z.uuid(), expectedRevision: z.number().int().min(0).safe(),
  digest: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: PublicTimeSchema,
});
export const RoutineProposalLookupSchema = z.strictObject({ proposalId: z.uuid() });
export const RoutineProposalSummarySchema = RoutineProposalSchema.pick({
  proposalId: true, routineId: true, conversationId: true, title: true, expectedRevision: true, expiresAt: true,
});
/** Mutable disposition is separate from the immutable preview/digest/expiry. */
export const RoutineProposalViewSchema = z.strictObject({
  proposal: RoutineProposalSchema, state: z.enum(['pending', 'confirmed', 'superseded', 'expired']),
});
export const RoutineSchema = RoutineDefinitionSchema.extend({
  routineId: z.uuid(), revision: RevisionSchema, status: z.enum(['active', 'paused', 'ended']),
  confirmedAt: PublicTimeSchema, nextAt: PublicTimeSchema.nullable(),
});
export const OccurrenceSchema = z.strictObject({
  occurrenceId: z.uuid(), routineId: z.uuid(), revision: RevisionSchema,
  kind: z.enum(['scheduled', 'run_now']), scheduledAt: PublicTimeSchema,
  taskId: z.uuid().nullable(), status: z.enum(['reserved', 'admitted', 'blocked', 'missed', 'settled']),
  reason: z.enum(['none', 'capacity', 'provider_unavailable', 'connection_required', 'policy_denied', 'paused', 'expired', 'dst_gap', 'superseded']),
});
export const RoutineDecisionSchema = z.strictObject({ proposalId: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/), expectedRevision: z.number().int().min(0).safe() });
export const RoutineControlSchema = z.strictObject({ routineId: z.uuid(), expectedRevision: RevisionSchema, requestId: z.uuid() });
export type Routine = z.infer<typeof RoutineSchema>;
export type RoutineProposalSummary = z.infer<typeof RoutineProposalSummarySchema>;
export type RoutineProposalView = z.infer<typeof RoutineProposalViewSchema>;
export type RoutineProposal = z.infer<typeof RoutineProposalSchema>;
export type Occurrence = z.infer<typeof OccurrenceSchema>;
export type ExecutionBudget = z.infer<typeof ExecutionBudgetSchema>;
