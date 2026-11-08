import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ConversationIdSchema } from '../conversation.js';

const SnippetSchema = z.string().max(600);

/** A paragraph of a memory file that matched: the file and the line the paragraph starts on. */
export const MemoryHitSchema = z.strictObject({ path: z.string().max(4096), line: z.number().int().positive(), snippet: SnippetSchema });
/** A message of a past conversation that matched. */
export const SessionHitSchema = z.strictObject({
  conversationId: ConversationIdSchema, title: z.string().max(200), project: z.string().max(4096).nullable(),
  role: z.enum(['owner', 'wivyn']), at: z.iso.datetime(), snippet: SnippetSchema,
});
/** A hit as a Vine builds it, before the contract checks it. */
export type MemoryHit = z.input<typeof MemoryHitSchema>;
export type SessionHit = z.input<typeof SessionHitSchema>;

/**
 * Hiraeth, memory as files (ADR-0018). `search` looks through the memory files and past conversations by substring,
 * as Wivyn's `memory_search` and `session_search` do; `project` keeps conversations in that directory only.
 */
export const hiraeth = defineContract({
  name: 'hiraeth',
  methods: {
    search: {
      input: z.strictObject({ query: z.string().trim().min(1).max(200), project: z.string().max(4096).optional() }),
      output: z.strictObject({ memory: z.array(MemoryHitSchema).max(50), sessions: z.array(SessionHitSchema).max(50) }),
    },
  },
});
