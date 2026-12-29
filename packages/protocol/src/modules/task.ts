import { z } from 'zod';
import { ThinkingLevelSchema } from './models.js';

/**
 * Multi-agent subagent tools (ADR-0040): Codex Multi-Agent V1 parity (`spawn_agent`, `send_input`,
 * `wait_agent`, `close_agent`, `resume_agent`) plus Wivyn's LayerFS staged branch tool (`agent_branch`).
 */
export const SPAWN_AGENT_TOOL = 'spawn_agent';
export const SEND_INPUT_TOOL = 'send_input';
export const WAIT_AGENT_TOOL = 'wait_agent';
export const CLOSE_AGENT_TOOL = 'close_agent';
export const RESUME_AGENT_TOOL = 'resume_agent';
export const AGENT_BRANCH_TOOL = 'agent_branch';

export const SUBAGENT_TOOLS = [
  SPAWN_AGENT_TOOL,
  SEND_INPUT_TOOL,
  WAIT_AGENT_TOOL,
  CLOSE_AGENT_TOOL,
  RESUME_AGENT_TOOL,
  AGENT_BRANCH_TOOL,
] as const;
export type SubagentToolName = (typeof SUBAGENT_TOOLS)[number];

export const SUBAGENT_LIMITS = {
  maxDepth: 1,
  maxThreads: 6,
  defaultWaitTimeoutMs: 30_000,
  minWaitTimeoutMs: 10_000,
  maxWaitTimeoutMs: 3_600_000,
  message: 4_000,
  description: 100,
  maxTargets: 32,
} as const;

export const AgentRoleSchema = z.enum(['default', 'explorer', 'worker']);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const AgentModeSchema = z.enum(['apply', 'dry_run']);
export type AgentMode = z.infer<typeof AgentModeSchema>;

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
    mergedFiles: z.array(z.string()).optional(),
    conflictFiles: z.array(z.string()).optional(),
    stagedBranch: z.string().optional(),
  }),
  z.strictObject({ status: z.literal('errored'), message: z.string() }),
  z.strictObject({ status: z.literal('shutdown') }),
  z.strictObject({ status: z.literal('not_found') }),
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/** Codex parity: final iff status is NOT `pending_init`, `running`, or `interrupted`. */
export function isFinalAgentStatus(status: AgentStatus | AgentStatusKind): boolean {
  const kind = typeof status === 'string' ? status : status.status;
  return kind !== 'pending_init' && kind !== 'running' && kind !== 'interrupted';
}

export const SpawnAgentArgumentsSchema = z.strictObject({
  message: z.string().trim().min(1).max(SUBAGENT_LIMITS.message),
  agent_type: AgentRoleSchema.optional(),
  fork_context: z.boolean().optional(),
  model: z.string().trim().min(1).max(200).optional(),
  reasoning_effort: ThinkingLevelSchema.optional(),
  mode: AgentModeSchema.optional(),
});
export type SpawnAgentArguments = z.infer<typeof SpawnAgentArgumentsSchema>;

export const SpawnAgentResultSchema = z.strictObject({
  agent_id: z.uuid(),
  nickname: z.string().min(1).max(64).nullable(),
});
export type SpawnAgentResult = z.infer<typeof SpawnAgentResultSchema>;

export const SpawnAgentDetailsSchema = z.strictObject({
  agent_id: z.uuid(),
  conversationId: z.uuid(),
  role: AgentRoleSchema,
  nickname: z.string().min(1).max(64).nullable().optional(),
  mode: AgentModeSchema.optional(),
});
export type SpawnAgentDetails = z.infer<typeof SpawnAgentDetailsSchema>;

export const SendInputArgumentsSchema = z.strictObject({
  target: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(SUBAGENT_LIMITS.message),
  interrupt: z.boolean().optional(),
});
export type SendInputArguments = z.infer<typeof SendInputArgumentsSchema>;

export const SendInputResultSchema = z.strictObject({
  submission_id: z.uuid(),
});
export type SendInputResult = z.infer<typeof SendInputResultSchema>;

export const WaitAgentArgumentsSchema = z.strictObject({
  targets: z.array(z.string().trim().min(1).max(128)).min(1).max(SUBAGENT_LIMITS.maxTargets),
  timeout_ms: z.number().int().positive().optional(),
});
export type WaitAgentArguments = z.infer<typeof WaitAgentArgumentsSchema>;

// Prefix every key before Zod's record parser, then restore own data properties.
// overwrite keeps the record's JSON Schema (and Swift dictionary type) intact.
const AgentStatusMapSchema = z.preprocess(value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
  return Object.fromEntries(Object.keys(value).map(key =>
    ['_' + key, Object.getOwnPropertyDescriptor(value, key)?.value]));
}, z.record(z.string(), AgentStatusSchema).overwrite(record =>
  Object.fromEntries(Object.entries(record).map(([key, status]) => [key.slice(1), status]))));

export const WaitAgentResultSchema = z.strictObject({
  status: AgentStatusMapSchema,
  timed_out: z.boolean(),
});
export type WaitAgentResult = z.infer<typeof WaitAgentResultSchema>;

export const WaitAgentDetailsSchema = z.strictObject({
  status: AgentStatusMapSchema,
  timed_out: z.boolean(),
  conversationIds: z.array(z.uuid()).optional(),
  changedFiles: z.array(z.string()).optional(),
  mergedFiles: z.array(z.string()).optional(),
  conflictFiles: z.array(z.string()).optional(),
  stagedBranches: z.array(z.string()).optional(),
});
export type WaitAgentDetails = z.infer<typeof WaitAgentDetailsSchema>;

export function parseAgentStatusRecord(input: Record<string, unknown>): Record<string, AgentStatus> {
  return AgentStatusMapSchema.parse(input);
}

export function parseWaitAgentResult(input: {
  status: Record<string, unknown>;
  timed_out: boolean;
}): WaitAgentResult {
  return WaitAgentResultSchema.parse(input);
}

export function parseWaitAgentDetails(input: {
  status: Record<string, unknown>;
  timed_out: boolean;
  conversationIds?: string[] | undefined;
  changedFiles?: string[] | undefined;
  mergedFiles?: string[] | undefined;
  conflictFiles?: string[] | undefined;
  stagedBranches?: string[] | undefined;
}): WaitAgentDetails {
  return WaitAgentDetailsSchema.parse(input);
}

export const CloseAgentArgumentsSchema = z.strictObject({
  target: z.string().trim().min(1).max(128),
});
export type CloseAgentArguments = z.infer<typeof CloseAgentArgumentsSchema>;

export const CloseAgentResultSchema = z.strictObject({
  previous_status: AgentStatusSchema,
});
export type CloseAgentResult = z.infer<typeof CloseAgentResultSchema>;

export const ResumeAgentArgumentsSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
});
export type ResumeAgentArguments = z.infer<typeof ResumeAgentArgumentsSchema>;

export const ResumeAgentResultSchema = z.strictObject({
  status: AgentStatusSchema,
});
export type ResumeAgentResult = z.infer<typeof ResumeAgentResultSchema>;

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
