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
export type NodeSummary = z.infer<typeof NodeSummarySchema>;
export type NodeView = z.infer<typeof NodeViewSchema>;
export type ConcernView = z.infer<typeof ConcernViewSchema>;
export type DispositionView = z.infer<typeof DispositionViewSchema>;
export type ChangesetKind = z.infer<typeof ChangesetKindSchema>;
export type ChangesetSummary = z.infer<typeof ChangesetSummarySchema>;
export type OpView = z.infer<typeof OpViewSchema>;

export const TypedMemoryTypeSchema = z.enum(['world', 'user_profile', 'behavior', 'workstream']);
export const WorldEntityKindSchema = z.enum(['person', 'place', 'organization']);
export const WorkstreamLifecycleStatusSchema = z.enum(['active', 'paused', 'completed', 'archived']);
export const TypedFactStatusSchema = z.enum(['active', 'superseded', 'forgotten', 'archived']);
export const TypedFactProvenanceSchema = z.enum([
  'owner',
  'backgroundTask',
  'routine',
  'pulse',
  'internalFeedback',
  'migration',
  'sleep',
]);
export const TypedFactSourceSchema = z.enum(['told', 'observed', 'inferred', 'reflected', 'migrated']);
export const TypedRecordSummarySchema = z.strictObject({
  path: z.string().min(1).max(200),
  type: TypedMemoryTypeSchema,
  slug: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  entityKind: WorldEntityKindSchema.nullable(),
  lifecycleStatus: WorkstreamLifecycleStatusSchema,
  goal: z.string().max(500).nullable(),
  summary: z.string().max(500).nullable(),
  activeFactCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export const TypedRecordViewSchema = TypedRecordSummarySchema.extend({
  aliases: z.array(z.string().max(200)).max(32),
  createdAt: z.iso.datetime(),
});
export const TypedFactViewSchema = z.strictObject({
  id: MindIdSchema,
  recordPath: z.string().min(1).max(200),
  type: TypedMemoryTypeSchema,
  fact: z.string().min(1).max(1_000),
  date: z.string().min(1).max(32),
  status: TypedFactStatusSchema,
  validFrom: z.iso.datetime(),
  validUntil: z.iso.datetime().nullable(),
  supersededBy: MindIdSchema.nullable(),
  provenanceOrigin: TypedFactProvenanceSchema,
  source: TypedFactSourceSchema,
  scope: z.string().max(4096).nullable(),
  forgetReason: z.string().max(200).nullable(),
});
export const TypedRecallHitSchema = z.strictObject({
  id: MindIdSchema,
  date: z.string().min(1).max(32),
  type: TypedMemoryTypeSchema,
  recordPath: z.string().min(1).max(200),
  recordName: z.string().min(1).max(200),
  fact: z.string().min(1).max(1_000),
  status: TypedFactStatusSchema,
  validFrom: z.iso.datetime(),
  validUntil: z.iso.datetime().nullable(),
  provenanceOrigin: TypedFactProvenanceSchema,
  source: TypedFactSourceSchema,
});
export type TypedMemoryType = z.infer<typeof TypedMemoryTypeSchema>;
export type WorldEntityKind = z.infer<typeof WorldEntityKindSchema>;
export type WorkstreamLifecycleStatus = z.infer<typeof WorkstreamLifecycleStatusSchema>;
export type TypedFactStatus = z.infer<typeof TypedFactStatusSchema>;
export type TypedFactProvenance = z.infer<typeof TypedFactProvenanceSchema>;
export type TypedRecordSummary = z.infer<typeof TypedRecordSummarySchema>;
export type TypedRecordView = z.infer<typeof TypedRecordViewSchema>;
export type TypedFactView = z.infer<typeof TypedFactViewSchema>;
export type TypedRecallHit = z.infer<typeof TypedRecallHitSchema>;
