/** The protocol between the app and the core: the wire envelope, contracts, and one file per core module. */
export * from './wire/envelope.js';
export * from './wire/contract.js';
export * from './modules/index.js';
// The native generator consumes modules/index directly. Core clients also get project delegation.
export {
  task,
  SubagentIsolationSchema,
  type SubagentIsolation,
  WorktreeStatusSchema,
  type WorktreeStatus,
  SpawnAgentArgumentsSchema,
  type SpawnAgentArguments,
  SpawnAgentResultSchema,
  type SpawnAgentResult,
  SpawnAgentDetailsSchema,
  type SpawnAgentDetails,
} from './agent-projects.js';
import { messagingChannels } from './modules/channels.js';
export const channels = messagingChannels();
