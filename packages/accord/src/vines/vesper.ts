import { z } from 'zod';
import { defineContract } from '../contract.js';

/** A local day, `YYYY-MM-DD`. */
export const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** How a daily review ended. */
export const VesperOutcomeSchema = z.enum(['changed', 'unchanged', 'skipped', 'failed']);

/** One daily review: the day it reviewed, when it ended, how, and a sentence for the owner. */
export const VesperRunSchema = z.strictObject({ day: DaySchema, at: z.iso.datetime(), outcome: VesperOutcomeSchema, message: z.string().max(500) });

/** Whether a review is running, the last day reviewed, and the last review. */
export const VesperStatusSchema = z.strictObject({ running: z.boolean(), lastDay: DaySchema.nullable(), last: VesperRunSchema.nullable() });
export type VesperRun = z.infer<typeof VesperRunSchema>;
export type VesperStatus = z.infer<typeof VesperStatusSchema>;

/**
 * Vesper, the memory curator (ADR-0018). `run` reviews the recent daily notes into the curated memory files now, even
 * on a day already reviewed, and answers when it ends; `status` says when it last ran and how.
 */
export const vesper = defineContract({
  name: 'vesper',
  methods: {
    run: { input: z.strictObject({}), output: VesperStatusSchema },
    status: { input: z.strictObject({}), output: VesperStatusSchema },
  },
});
