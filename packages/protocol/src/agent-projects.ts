import { z } from 'zod';
import { ConversationMetadataSchema } from './modules/conversations/index.js';
import {
  SpawnAgentArgumentsSchema as BaseSpawnArguments,
  SpawnAgentDetailsSchema as BaseSpawnDetails,
  SpawnAgentResultSchema as BaseSpawnResult,
} from './modules/task.js';
import { defineContract } from './wire/contract.js';

export const SubagentIsolationSchema = z.enum(['shared', 'worktree']);
export type SubagentIsolation = z.infer<typeof SubagentIsolationSchema>;

export const WorktreeStatusSchema = z.enum(['active', 'retained', 'cleaned']);
export type WorktreeStatus = z.infer<typeof WorktreeStatusSchema>;

/** Core agent APIs are additive to the existing native client contract. */
export const SpawnAgentArgumentsSchema = BaseSpawnArguments.extend({
  working_dir: z.string().min(1).max(4096).optional(),
  isolation: SubagentIsolationSchema.optional(),
});
export type SpawnAgentArguments = z.infer<typeof SpawnAgentArgumentsSchema>;

export const SpawnAgentResultSchema = BaseSpawnResult.extend({
  isolation: SubagentIsolationSchema.optional(),
  worktree_path: z.string().min(1).max(4096).optional(),
});
export type SpawnAgentResult = z.infer<typeof SpawnAgentResultSchema>;

export const SpawnAgentDetailsSchema = BaseSpawnDetails.extend({
  isolation: SubagentIsolationSchema.optional(),
  source_repo_dir: z.string().min(1).max(4096).optional(),
  worktree_path: z.string().min(1).max(4096).optional(),
});
export type SpawnAgentDetails = z.infer<typeof SpawnAgentDetailsSchema>;

const project = z.strictObject({
  conversationId: z.uuid(),
  agentId: z.uuid(),
  agentPath: z.string(),
  workingDir: z.string().nullable(),
  promoted: z.boolean(),
  isolation: SubagentIsolationSchema,
  sourceRepoDir: z.string().nullable(),
  worktreePath: z.string().nullable(),
  worktreeStatus: WorktreeStatusSchema.nullable(),
});

export const task = defineContract({
  name: 'task',
  methods: {
    projects: { input: z.strictObject({ ownerConversationId: z.uuid() }), output: z.array(project) },
    promote: {
      input: z.strictObject({ conversationId: z.uuid() }),
      output: ConversationMetadataSchema.extend({ promoted: z.literal(true) }),
    },
  },
});
