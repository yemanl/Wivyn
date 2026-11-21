import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
/** `files`: the paths one search returns at most. `query`: the characters of a search. */
export const FILE_SEARCH_LIMITS = { files: 50, query: 200 } as const;

export const LspActiveInstanceSchema = z.strictObject({
  root: z.string().min(1).max(4096),
  openedDocs: z.number().int().min(0),
  lastUsedAt: z.number().int().min(0),
});
export type LspActiveInstance = z.infer<typeof LspActiveInstanceSchema>;

export const LspServerStatusSchema = z.strictObject({
  id: z.string().min(1).max(64),
  displayName: z.string().min(1).max(128),
  extensions: z.array(z.string().min(1).max(32)).max(64),
  status: z.enum(['active', 'ready', 'missing', 'disabled']),
  binary: z.string().max(4096).nullable(),
  installHint: z.string().max(512).nullable(),
  custom: z.boolean(),
  instances: z.array(LspActiveInstanceSchema).max(64),
});
export type LspServerStatus = z.infer<typeof LspServerStatusSchema>;

export const LspOverviewSchema = z.strictObject({
  configPath: z.string().max(4096),
  servers: z.array(LspServerStatusSchema).max(64),
});
export type LspOverview = z.infer<typeof LspOverviewSchema>;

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
    lspStatus: {
      input: z.strictObject({}),
      output: LspOverviewSchema,
    },
    lspToggle: {
      input: z.strictObject({
        id: z.string().min(1).max(64),
        enabled: z.boolean(),
      }),
      output: LspOverviewSchema,
    },
    lspStop: {
      input: z.strictObject({
        id: z.string().min(1).max(64),
        root: z.string().min(1).max(4096).optional(),
      }),
      output: LspOverviewSchema,
    },
  },
  events: {
    lspChanged: LspOverviewSchema,
  },
});
