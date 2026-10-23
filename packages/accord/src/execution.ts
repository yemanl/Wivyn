import { z } from 'zod';
import { McpSnapshotSchema, McpServerDecisionSchema, McpToolDecisionSchema } from './mcp.js';
import { TaskCreateSchema, TaskBindingSchema, TaskListSchema, TaskViewSchema, TaskErrorCodeSchema } from './tasks.js';
import { McpErrorSchema } from './mcp.js';

export const MAX_EXECUTION_REQUEST_BYTES = 64_000;
export const MAX_EXECUTION_REPLY_BYTES = 12_000_000;
const envelope = { schemaVersion: z.literal(6), id: z.uuid() };
const empty = z.strictObject({});
const conversation = z.strictObject({ conversationId: z.uuid() });
const connection = McpServerDecisionSchema.omit({ enabled: true });
export const WebStatusSchema = z.strictObject({ enabled: z.boolean(), provider: z.string().max(80).nullable(), restartRequired: z.boolean() });
export const ExecutionRequestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ ...envelope, operation: z.literal('web_status'), input: empty }),
  z.strictObject({ ...envelope, operation: z.literal('web_revoke'), input: empty }),
  z.strictObject({ ...envelope, operation: z.literal('web_set'), input: z.strictObject({ enabled: z.boolean() }) }),
  z.strictObject({ ...envelope, operation: z.literal('mcp_snapshot'), input: empty }),
  z.strictObject({ ...envelope, operation: z.literal('mcp_server'), input: McpServerDecisionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('mcp_tool'), input: McpToolDecisionSchema }),
  z.strictObject({ ...envelope, operation: z.literal('mcp_connect'), input: connection }),
  z.strictObject({ ...envelope, operation: z.literal('mcp_disconnect'), input: connection }),
  z.strictObject({ ...envelope, operation: z.literal('task_create'), input: TaskCreateSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_list'), input: conversation }),
  z.strictObject({ ...envelope, operation: z.literal('task_get'), input: TaskBindingSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_cancel'), input: TaskBindingSchema }),
  z.strictObject({ ...envelope, operation: z.literal('task_attach'), input: TaskBindingSchema }),
]);
export const ExecutionReplySchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...envelope, kind: z.literal('web_status'), value: WebStatusSchema }),
  z.strictObject({ ...envelope, kind: z.literal('web_revoke'), value: WebStatusSchema }),
  z.strictObject({ ...envelope, kind: z.literal('web_set'), value: WebStatusSchema }),
  z.strictObject({ ...envelope, kind: z.literal('mcp_snapshot'), value: McpSnapshotSchema }),
  z.strictObject({ ...envelope, kind: z.literal('mcp_server'), value: McpSnapshotSchema }),
  z.strictObject({ ...envelope, kind: z.literal('mcp_tool'), value: McpSnapshotSchema }),
  z.strictObject({ ...envelope, kind: z.literal('mcp_connect'), value: McpSnapshotSchema }),
  z.strictObject({ ...envelope, kind: z.literal('mcp_disconnect'), value: McpSnapshotSchema }),
  z.strictObject({ ...envelope, kind: z.literal('task_create'), value: TaskViewSchema }),
  z.strictObject({ ...envelope, kind: z.literal('task_get'), value: TaskViewSchema }),
  z.strictObject({ ...envelope, kind: z.literal('task_cancel'), value: TaskViewSchema }),
  z.strictObject({ ...envelope, kind: z.literal('task_attach'), value: z.strictObject({ streamId: z.uuid() }) }),
  z.strictObject({ ...envelope, kind: z.literal('task_list'), value: TaskListSchema }),
  z.strictObject({ ...envelope, kind: z.literal('error'), code: z.union([McpErrorSchema, TaskErrorCodeSchema, z.literal('web_configuration_required')]) }),
]);
export type ExecutionRequest = z.infer<typeof ExecutionRequestSchema>;
export type ExecutionReply = z.infer<typeof ExecutionReplySchema>;
export interface ExecutionBridge {
  webStatus(): Promise<z.infer<typeof WebStatusSchema>>;
  setWeb(enabled: boolean): Promise<z.infer<typeof WebStatusSchema>>;
  revokeWeb(): Promise<z.infer<typeof WebStatusSchema>>;
  mcp: import('./mcp.js').McpManagementClient;
  attachTask(binding: z.infer<typeof TaskBindingSchema>): Promise<{ streamId: string }>;
  tasks: import('./tasks.js').BackgroundTaskClient;
}
