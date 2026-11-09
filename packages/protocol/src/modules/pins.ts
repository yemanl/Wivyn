import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ConversationPinSetSchema, ConversationPinsReorderSchema, ConversationPinsSchema } from '../conversation-pins.js';

/** Errors: `unknown_conversation`, `capacity`, `pins_conflict`, `pins_unavailable`. */
export const pins = defineContract({
  name: 'pins',
  methods: {
    read: { input: z.strictObject({}), output: ConversationPinsSchema },
    set: { input: ConversationPinSetSchema, output: ConversationPinsSchema },
    reorder: { input: ConversationPinsReorderSchema, output: ConversationPinsSchema },
  },
});
