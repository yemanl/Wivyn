import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { DispositionViewSchema } from './mind.js';

export const self = defineContract({
  name: 'self',
  methods: {
    portrait: {
      input: z.strictObject({}),
      output: z.strictObject({ narrative: z.string().max(20_000), dispositions: z.array(DispositionViewSchema).max(1_000), relationship: z.strictObject({ summary: z.string().max(20_000) }) }),
    },
  },
  events: { changed: z.strictObject({}) },
});
