import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ChangesetIdSchema, ConcernViewSchema, MindIdSchema } from './mind.js';

export const emotion = defineContract({
  name: 'emotion',
  methods: {
    thread: {
      input: z.strictObject({ days: z.number().int().min(1).max(366) }),
      output: z.strictObject({ days: z.array(z.strictObject({ date: z.iso.date(), tone: z.enum(['low', 'even', 'bright']), felt: z.array(z.string().max(2_000)).max(100) })).max(366) }),
    },
    concerns: { input: z.strictObject({}), output: z.strictObject({ concerns: z.array(ConcernViewSchema).max(1_000) }) },
    release: { input: z.strictObject({ id: MindIdSchema }), output: ChangesetIdSchema },
  },
  events: { changed: z.strictObject({}) },
});
