import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
/** `files`: the paths one search returns at most. `query`: the characters of a search. */
export const FILE_SEARCH_LIMITS = { files: 50, query: 200 } as const;

/**
 * Tools: the computer a conversation works on. `files` finds files of the conversation's project for the owner to
 * mention as `@path`: paths relative to `root`, best match first, the shortest paths for an empty query. A conversation
 * without a project has no `root` and no files to offer. Errors: `unknown_conversation`.
 */
export const tools = defineContract({
  name: 'tools',
  methods: {
    files: {
      input: z.strictObject({
        conversationId: ConversationIdSchema.optional(),
        cwd: z.string().min(1).max(4096).optional(),
        query: z.string().max(FILE_SEARCH_LIMITS.query),
      }),
      output: z.strictObject({ root: z.string().nullable(), files: z.array(z.string().min(1).max(4096)).max(FILE_SEARCH_LIMITS.files) }),
    },
  },
});
