import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { DispositionViewSchema,MindCursorSchema } from './mind.js';

export const self = defineContract({
  name: 'self',
  methods: {
    portrait: {
      input: z.strictObject({cursor:MindCursorSchema.optional()}),
      output: z.strictObject({ next:MindCursorSchema.nullable(),narrative: z.string().max(20_000), dispositions: z.array(DispositionViewSchema).max(100), relationship: z.strictObject({ summary: z.string().max(20_000) }) }),
    },
  },
  events: { changed: z.strictObject({}) },
});
