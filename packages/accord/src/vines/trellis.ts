import { z } from 'zod';
import { defineContract } from '../contract.js';
import { HealthSchema } from '../conversation.js';
import { VineStatusSchema } from '../settings.js';

/** The host itself, reached like any Vine: whether Heartwood runs, and which user Vines loaded. */
export const trellis = defineContract({
  name: 'trellis',
  methods: {
    health: { input: z.strictObject({}), output: HealthSchema },
    vines: { input: z.strictObject({}), output: z.array(VineStatusSchema).max(256) },
  },
});
