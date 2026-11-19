import { z } from 'zod';

export const MindIdSchema = z.string().min(1).max(200);
export const MindCursorSchema = z.string().min(1).max(2_000);
export const NodeKindSchema = z.enum(['episode', 'concept', 'belief', 'procedure']);
export const NodeSourceSchema = z.enum(['told', 'observed', 'inferred', 'reflected']);
export const EdgeKindSchema = z.enum(['evokes', 'caused_by', 'refines', 'contradicts', 'relates_to', 'similar_cue', 'co_activated']);
export const ChangesetOriginSchema = z.enum(['turn', 'sleep', 'tool', 'owner', 'rewind', 'explore']);
/** What a changeset did, named by the core at the point that commits it; `summary` is only the core's log line. */
export const ChangesetKindSchema = z.enum([
  'sleep_consolidate', 'sleep_reflect', 'sleep_mood', 'sleep_presence',
  'revert', 'revert_night', 'revert_night_phase', 'rewind', 'rewind_revert',
  'memory_remember', 'memory_revise', 'owner_revise', 'forget', 'release_concern', 'view_presence', 'exploration_budget',
  'introspect', 'settle', 'introspection_truncated', 'introspection_malformed',
  'weave_cues', 'prune_cues', 'skill_draft', 'curiosity_open', 'curiosity_exploring', 'curiosity_answered',
]);
export const MindModuleSchema = z.enum(['memory', 'emotion', 'self', 'pulse']);
export const ChangesetIdSchema = z.strictObject({ changesetId: MindIdSchema });
export const NodeSummarySchema = z.strictObject({
  id: MindIdSchema,
  kind: NodeKindSchema,
  title: z.string().min(1).max(500),
  whenToRecall: z.string().max(2_000),
  scope: z.string().max(4096).nullable(),
  status: z.enum(['active', 'superseded', 'archived']),
  source: NodeSourceSchema,
  rewound: z.boolean(),
  createdAt: z.iso.datetime(),
});
export const NodeViewSchema = NodeSummarySchema.extend({ content: z.string().max(100_000), supersededBy: MindIdSchema.nullable() });
/** An edge of the node asked about; `other` is the node at its far end, so a link can be named without a second call. */
export const EdgeViewSchema = z.strictObject({ from: MindIdSchema, to: MindIdSchema, kind: EdgeKindSchema, other: NodeSummarySchema });
export const EvidenceViewSchema = z.strictObject({
  conversationId: z.uuid(), requestId: z.uuid(), role: z.enum(['owner', 'wivyn']),
  quote: z.string().max(20_000), start: z.number().int().nonnegative(), end: z.number().int().nonnegative(),
  available: z.boolean(),
});
export const ConcernViewSchema = z.strictObject({
  id: MindIdSchema, summary: z.string().max(4_000), whenToSurface: z.string().max(4_000),
  horizonAt: z.iso.datetime().nullable(), status: z.enum(['open', 'surfaced', 'resolved', 'released', 'dormant']),
});
export const DispositionViewSchema = z.strictObject({
  id: MindIdSchema, kind: z.enum(['taste', 'habit', 'value', 'aversion']), statement: z.string().max(4_000),
  status: z.enum(['candidate', 'held', 'retired']),
});
export const ChangesetSummarySchema = z.strictObject({
  id: MindIdSchema, kind: ChangesetKindSchema, summary: z.string().max(2_000), origin: ChangesetOriginSchema,
  createdAt: z.iso.datetime(), reverted: z.boolean(),
});
export const OpViewSchema = z.strictObject({
  module: MindModuleSchema, op: z.string().min(1).max(100), id: z.string().min(1).max(4_000),
  summary: z.string().max(2_000), before: z.string().max(100_000).nullable(), after: z.string().max(100_000).nullable(),
});
export const RejectedOpViewSchema = z.strictObject({ op: OpViewSchema, reason: z.string().max(2_000) });
export const VisibilityEventSchema = z.strictObject({
  id: MindIdSchema, kind: z.enum(['tamper', 'escape','mind_backoff','mind_recovered','compaction_degraded','forget_unreachable']), detail: z.string().max(4_000), at: z.iso.datetime(),
});
export const ExplorationBudgetSchema = z.strictObject({
  perRunTokens: z.number().int().positive().max(10_000_000),
  dailyTokens: z.number().int().positive().max(100_000_000),
});
export type NodeSummary = z.infer<typeof NodeSummarySchema>;
export type NodeView = z.infer<typeof NodeViewSchema>;
export type ConcernView = z.infer<typeof ConcernViewSchema>;
export type DispositionView = z.infer<typeof DispositionViewSchema>;
export type ChangesetKind = z.infer<typeof ChangesetKindSchema>;
export type ChangesetSummary = z.infer<typeof ChangesetSummarySchema>;
export type OpView = z.infer<typeof OpViewSchema>;
