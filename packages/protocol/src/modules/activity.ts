import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ActivityEventSchema, ACTIVITY_LIMITS } from '../activity.js';

const stream = z.strictObject({ streamId: z.uuid() });

/** The live activity of one conversation, attached by the window that shows it. */
export const activity = defineContract({
  name: 'activity',
  methods: {
    attach: { input: z.strictObject({ conversationId: z.uuid() }), output: stream },
    poll: { input: stream, output: z.array(ActivityEventSchema).max(ACTIVITY_LIMITS.bufferedEvents) },
    detach: { input: stream, output: z.null() },
  },
});
