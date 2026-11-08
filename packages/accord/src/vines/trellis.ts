import { z } from 'zod';
import { defineContract } from '../contract.js';
import { VineStatusSchema } from '../settings.js';
import { VineNameSchema } from '../wire.js';

/**
 * The host itself, reached like any Vine: every Vine it knows and whether each runs. `switch` turns a Vine on or off
 * without a restart and remembers it in `~/.wivyn/vines.json`. Errors: `unknown_vine`, `essential_vine`.
 */
export const trellis = defineContract({
  name: 'trellis',
  methods: {
    vines: { input: z.strictObject({}), output: z.array(VineStatusSchema).max(256) },
    switch: { input: z.strictObject({ name: VineNameSchema, on: z.boolean() }), output: z.null() },
  },
  events: {
    /** A Vine loaded, failed, or was switched on or off. */
    changed: z.strictObject({}),
  },
});
