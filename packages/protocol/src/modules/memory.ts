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
} from './mind.js';
/** Her mind graph as the owner sees and changes it. */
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
  },
  events: {
    /** Mind state changed. */
    changed: z.strictObject({}),
  },
});
