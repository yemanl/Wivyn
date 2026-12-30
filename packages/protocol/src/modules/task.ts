import { z } from 'zod';
import { ThinkingLevelSchema } from './models.js';

/**
 * Multi-agent subagent tools (ADR-0041): Codex Multi-Agent V2 tool surface (`spawn_agent`,
 * `send_message`, `followup_task`, `wait_agent`, `interrupt_agent`, `list_agents`) plus Wivyn's
 * LayerFS staged branch tool (`agent_branch`) for opt-in `dry_run` workspaces.
 */
export const SPAWN_AGENT_TOOL = 'spawn_agent';
export const SEND_MESSAGE_TOOL = 'send_message';
export const FOLLOWUP_TASK_TOOL = 'followup_task';
export const WAIT_AGENT_TOOL = 'wait_agent';
export const INTERRUPT_AGENT_TOOL = 'interrupt_agent';
export const LIST_AGENTS_TOOL = 'list_agents';
export const AGENT_BRANCH_TOOL = 'agent_branch';

export const SUBAGENT_TOOLS = [
  SPAWN_AGENT_TOOL,
  SEND_MESSAGE_TOOL,
  FOLLOWUP_TASK_TOOL,
  WAIT_AGENT_TOOL,
  INTERRUPT_AGENT_TOOL,
  LIST_AGENTS_TOOL,
  AGENT_BRANCH_TOOL,
] as const;
export type SubagentToolName = (typeof SUBAGENT_TOOLS)[number];

export const SUBAGENT_LIMITS = {
  maxDepth: 1,
  maxActiveSubagents: 3,
  defaultWaitTimeoutMs: 30_000,
  minWaitTimeoutMs: 10_000,
  maxWaitTimeoutMs: 3_600_000,
  message: 4_000,
  description: 100,
  taskNameMaxLength: 64,
  agentPathMaxLength: 256,
} as const;

export const AgentWorkspaceModeSchema = z.enum(['shared', 'dry_run']);
export type AgentWorkspaceMode = z.infer<typeof AgentWorkspaceModeSchema>;

export const ForkTurnsSchema = z.enum(['all', 'none']);
export type ForkTurns = z.infer<typeof ForkTurnsSchema>;

export const AgentBranchActionSchema = z.enum(['apply', 'discard']);
export type AgentBranchAction = z.infer<typeof AgentBranchActionSchema>;

export const AgentStatusKindSchema = z.enum([
  'pending_init',
  'running',
  'interrupted',
  'completed',
  'errored',
  'shutdown',
  'not_found',
]);
export type AgentStatusKind = z.infer<typeof AgentStatusKindSchema>;

export const AgentStatusSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending_init') }),
  z.strictObject({ status: z.literal('running') }),
  z.strictObject({ status: z.literal('interrupted') }),
  z.strictObject({
    status: z.literal('completed'),
    last_agent_message: z.string().nullable().optional(),
    changedFiles: z.array(z.string()).optional(),
    stagedBranch: z.string().optional(),
  }),
  z.strictObject({ status: z.literal('errored'), message: z.string() }),
  z.strictObject({ status: z.literal('shutdown') }),
  z.strictObject({ status: z.literal('not_found') }),
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/** True when status represents an active running slot (`pending_init` or `running`). */
export function isActiveAgentStatus(status: AgentStatus | AgentStatusKind): boolean {
  const kind = typeof status === 'string' ? status : status.status;
  return kind === 'pending_init' || kind === 'running';
}

/** True when status is settled (`completed`, `errored`, `shutdown`, or `not_found`). */
export function isFinalAgentStatus(status: AgentStatus | AgentStatusKind): boolean {
  const kind = typeof status === 'string' ? status : status.status;
  return kind !== 'pending_init' && kind !== 'running' && kind !== 'interrupted';
}

export const SpawnAgentArgumentsSchema = z.strictObject({
  task_name: z.string().trim().min(1).max(SUBAGENT_LIMITS.taskNameMaxLength),
  message: z.string().trim().min(1).max(SUBAGENT_LIMITS.message),
  fork_turns: ForkTurnsSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  reasoning_effort: ThinkingLevelSchema.optional(),
  mode: AgentWorkspaceModeSchema.optional(),
});
export type SpawnAgentArguments = z.infer<typeof SpawnAgentArgumentsSchema>;

export const SpawnAgentResultSchema = z.strictObject({
  task_name: z.string().min(1).max(SUBAGENT_LIMITS.taskNameMaxLength),
  agent_path: z.string().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
});
export type SpawnAgentResult = z.infer<typeof SpawnAgentResultSchema>;

export const SpawnAgentDetailsSchema = z.strictObject({
  agent_id: z.uuid(),
  task_name: z.string().min(1).max(SUBAGENT_LIMITS.taskNameMaxLength),
  agent_path: z.string().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
  conversationId: z.uuid(),
  mode: AgentWorkspaceModeSchema.optional(),
  fork_turns: ForkTurnsSchema.optional(),
  model: z.string().min(1).max(200).optional(),
});
export type SpawnAgentDetails = z.infer<typeof SpawnAgentDetailsSchema>;

export const SendMessageArgumentsSchema = z.strictObject({
  target: z.string().trim().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
  message: z.string().trim().min(1).max(SUBAGENT_LIMITS.message),
});
export type SendMessageArguments = z.infer<typeof SendMessageArgumentsSchema>;

export const SendMessageResultSchema = z.strictObject({
  ok: z.boolean(),
});
export type SendMessageResult = z.infer<typeof SendMessageResultSchema>;

export const FollowupTaskArgumentsSchema = z.strictObject({
  target: z.string().trim().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
  message: z.string().trim().min(1).max(SUBAGENT_LIMITS.message),
});
export type FollowupTaskArguments = z.infer<typeof FollowupTaskArgumentsSchema>;

export const FollowupTaskResultSchema = z.strictObject({
  ok: z.boolean(),
  agent_path: z.string().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
});
export type FollowupTaskResult = z.infer<typeof FollowupTaskResultSchema>;

export const WaitAgentArgumentsSchema = z.strictObject({
  timeout_ms: z.number().int().positive().optional(),
});
export type WaitAgentArguments = z.infer<typeof WaitAgentArgumentsSchema>;

export const WaitAgentResultSchema = z.strictObject({
  message: z.string(),
  timed_out: z.boolean(),
});
export type WaitAgentResult = z.infer<typeof WaitAgentResultSchema>;

export const WaitAgentDetailsSchema = z.strictObject({
  message: z.string(),
  timed_out: z.boolean(),
});
export type WaitAgentDetails = z.infer<typeof WaitAgentDetailsSchema>;

export const InterruptAgentArgumentsSchema = z.strictObject({
  target: z.string().trim().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
});
export type InterruptAgentArguments = z.infer<typeof InterruptAgentArgumentsSchema>;

export const InterruptAgentResultSchema = z.strictObject({
  previous_status: AgentStatusSchema,
});
export type InterruptAgentResult = z.infer<typeof InterruptAgentResultSchema>;

export const ListAgentsArgumentsSchema = z.strictObject({
  path_prefix: z.string().trim().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength).optional(),
});
export type ListAgentsArguments = z.infer<typeof ListAgentsArgumentsSchema>;

export const ListAgentsEntrySchema = z.strictObject({
  agent_name: z.string().min(1).max(SUBAGENT_LIMITS.taskNameMaxLength),
  agent_path: z.string().min(1).max(SUBAGENT_LIMITS.agentPathMaxLength),
  agent_status: AgentStatusSchema,
  workspace_mode: AgentWorkspaceModeSchema.optional(),
  staged_branch: z.string().min(1).max(64).optional(),
});
export type ListAgentsEntry = z.infer<typeof ListAgentsEntrySchema>;

export const ListAgentsResultSchema = z.strictObject({
  agents: z.array(ListAgentsEntrySchema),
});
export type ListAgentsResult = z.infer<typeof ListAgentsResultSchema>;

export const AgentBranchArgumentsSchema = z.strictObject({
  action: AgentBranchActionSchema,
  branch: z.string().trim().min(1).max(64),
});
export type AgentBranchArguments = z.infer<typeof AgentBranchArgumentsSchema>;

export const AgentBranchDetailsSchema = z.strictObject({
  action: AgentBranchActionSchema,
  branch: z.string().min(1).max(64),
  changedFiles: z.array(z.string()).optional(),
  mergedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
});
export type AgentBranchDetails = z.infer<typeof AgentBranchDetailsSchema>;
