import { z } from 'zod';
import { ConversationMetadataSchema } from './modules/conversations/index.js';
import { SpawnAgentArgumentsSchema as BaseSpawnArguments } from './modules/task.js';
import { defineContract } from './wire/contract.js';

/** Core agent APIs are additive to the existing native client contract. */
export const SpawnAgentArgumentsSchema = BaseSpawnArguments.extend({
  working_dir: z.string().min(1).max(4096).optional(),
});
export type SpawnAgentArguments = z.infer<typeof SpawnAgentArgumentsSchema>;

const project = z.strictObject({
  conversationId: z.uuid(),
  agentId: z.uuid(),
  agentPath: z.string(),
  workingDir: z.string().nullable(),
  promoted: z.boolean(),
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
