import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import {
  ChangesetIdSchema,
  EdgeViewSchema,
  EvidenceViewSchema,
  MindCursorSchema,
  MindIdSchema,
  NodeKindSchema,
  NodeSummarySchema,
  NodeViewSchema,
  TypedFactViewSchema,
  TypedMemoryTypeSchema,
  TypedRecallHitSchema,
  TypedRecordSummarySchema,
  TypedRecordViewSchema,
  WorldEntityKindSchema,
  WorkstreamLifecycleStatusSchema,
} from './mind.js';

const TypedWriteMetaSchema = z.strictObject({
  path: z.string().min(1).max(200).optional(),
  kind: WorldEntityKindSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  aliases: z.array(z.string().min(1).max(200)).max(16).optional(),
  goal: z.string().max(500).optional(),
  lifecycleStatus: WorkstreamLifecycleStatusSchema.optional(),
  date: z.string().min(1).max(32).optional(),
  scope: z.string().max(4096).optional(),
  quote: z.string().max(4_000).optional(),
});

const TypedForgetMetaSchema = z.strictObject({
  path: z.string().min(1).max(200).optional(),
  kind: WorldEntityKindSchema.optional(),
  name: z.string().min(1).max(200).optional(),
  reason: z.string().max(200).optional(),
});

/** Her mind graph and typed memory as the owner sees and changes it. */
export const memory = defineContract({
  name: 'memory',
  methods: {
    nodes: {
      input: z.strictObject({
        query: z.string().trim().min(1).max(200).optional(),
        kind: NodeKindSchema.optional(),
        scope: z.string().max(4096).optional(),
        cursor: MindCursorSchema.optional(),
      }),
      output: z.strictObject({
        nodes: z.array(NodeSummarySchema).max(100),
        next: MindCursorSchema.nullable(),
      }),
    },
    node: {
      input: z.strictObject({
        id: MindIdSchema,
        edgesCursor: MindCursorSchema.optional(),
        evidenceCursor: MindCursorSchema.optional(),
      }),
      output: z.strictObject({
        nextEdges: MindCursorSchema.nullable(),
        nextEvidence: MindCursorSchema.nullable(),
        node: NodeViewSchema,
        edges: z.array(EdgeViewSchema).max(100),
        evidence: z.array(EvidenceViewSchema).max(100),
      }),
    },
    revise: {
      input: z
        .strictObject({
          id: MindIdSchema,
          title: z.string().min(1).max(500).optional(),
          content: z.string().min(1).max(100_000).optional(),
          whenToRecall: z.string().min(1).max(2_000).optional(),
        })
        .refine(
          value =>
            value.title !== undefined || value.content !== undefined || value.whenToRecall !== undefined,
        ),
      output: ChangesetIdSchema.extend({ nodeId: MindIdSchema }),
    },
    forget: { input: z.strictObject({ id: MindIdSchema }), output: ChangesetIdSchema },
    records: {
      input: z.strictObject({
        type: TypedMemoryTypeSchema.optional(),
        within: z.string().min(1).max(200).optional(),
        includeArchived: z.boolean().optional(),
        cursor: MindCursorSchema.optional(),
      }),
      output: z.strictObject({
        records: z.array(TypedRecordSummarySchema).max(100),
        next: MindCursorSchema.nullable(),
      }),
    },
    record: {
      input: z.strictObject({
        path: z.string().min(1).max(200),
        includeHistorical: z.boolean().optional(),
        cursor: MindCursorSchema.optional(),
      }),
      output: z.strictObject({
        record: TypedRecordViewSchema,
        facts: z.array(TypedFactViewSchema).max(100),
        next: MindCursorSchema.nullable(),
      }),
    },
    recallTyped: {
      input: z.strictObject({
        query: z.string().min(1).max(2_000).optional(),
        path: z.string().min(1).max(200).optional(),
        type: TypedMemoryTypeSchema.optional(),
        within: z.string().min(1).max(200).optional(),
        after: z.string().min(1).max(64).optional(),
        before: z.string().min(1).max(64).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        includeHistorical: z.boolean().optional(),
      }),
      output: z.strictObject({
        record: TypedRecordViewSchema.nullable(),
        hits: z.array(TypedRecallHitSchema).max(100),
      }),
    },
    writeFact: {
      input: z.strictObject({
        type: TypedMemoryTypeSchema,
        fact: z.string().min(1).max(1_000),
        meta: TypedWriteMetaSchema.optional(),
      }),
      output: z.strictObject({
        changesetId: MindIdSchema.nullable(),
        action: z.enum([
          'written',
          'dedup_exact',
          'dedup_near_merged',
          'dedup_near_refined',
          'blocked_secret',
          'rejected',
        ]),
        recordPath: z.string().min(1).max(200).optional(),
        factId: MindIdSchema.optional(),
        supersededFactId: MindIdSchema.optional(),
        redacted: z.boolean().optional(),
        message: z.string().max(2_000).optional(),
      }),
    },
    forgetFact: {
      input: z.strictObject({
        type: TypedMemoryTypeSchema,
        fact: z.string().min(1).max(1_000),
        meta: TypedForgetMetaSchema.optional(),
      }),
      output: z.strictObject({
        changesetId: MindIdSchema.nullable(),
        status: z.enum(['forgotten', 'not_found', 'ambiguous', 'rejected']),
        recordPath: z.string().min(1).max(200).optional(),
        factId: MindIdSchema.optional(),
      }),
    },
  },
  events: {
    /** Mind state changed. */
    changed: z.strictObject({}),
  },
});
