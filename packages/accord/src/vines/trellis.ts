import { z } from 'zod';
import { defineContract } from '../contract.js';
import { VineStatusSchema } from '../settings.js';

/** The host itself, reached like any Vine: every Vine it knows and whether each loaded. */
export const trellis = defineContract({
  name: 'trellis',
  methods: {
    vines: { input: z.strictObject({}), output: z.array(VineStatusSchema).max(256) },
  },
});
