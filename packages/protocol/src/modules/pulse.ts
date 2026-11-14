import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ChangesetIdSchema, ChangesetSummarySchema, ExplorationBudgetSchema, MindCursorSchema, MindIdSchema, OpViewSchema, RejectedOpViewSchema, VisibilityEventSchema } from './mind.js';

const PresenceSchema = z.strictObject({ text: z.string().max(2_000).nullable() });
export const pulse = defineContract({
  name: 'pulse',
  methods: {
    presence: { input: z.strictObject({}), output: PresenceSchema },
    changesets: {
      input: z.strictObject({ cursor: MindCursorSchema.optional() }),
      output: z.strictObject({ changesets: z.array(ChangesetSummarySchema).max(100), next: MindCursorSchema.nullable() }),
    },
    changeset: {
      input: z.strictObject({ id: MindIdSchema }),
      output: ChangesetSummarySchema.extend({ ops: z.array(OpViewSchema).max(2_000), rejected: z.array(RejectedOpViewSchema).max(2_000) }),
    },
    revert: { input: z.strictObject({ id: MindIdSchema }), output: ChangesetIdSchema.extend({ skipped: z.array(OpViewSchema).max(2_000) }) },
    status: {
      input: z.strictObject({}),
      output: z.strictObject({ state: z.enum(['awake', 'sleeping', 'exploring']), lastSleepAt: z.iso.datetime().nullable(), events: z.array(VisibilityEventSchema).max(1_000) }),
    },
    settings: { input: z.strictObject({ budget: ExplorationBudgetSchema.optional() }), output: z.strictObject({ budget: ExplorationBudgetSchema }) },
  },
  events: { changed: z.strictObject({}), presence: PresenceSchema },
});
