import { z } from 'zod';

export const McpIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const McpFingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const McpErrorSchema = z.enum(['disabled', 'identity_changed', 'tool_denied', 'invalid_arguments', 'unsupported_schema', 'limit_exceeded', 'unavailable', 'timeout', 'cancelled', 'busy', 'settings_unavailable', 'invalid_request']);
export type McpErrorCode = z.infer<typeof McpErrorSchema>;
export const McpToolSchema = z.strictObject({
  name: McpIdSchema, identity: McpFingerprintSchema, description: z.string().max(1200),
  inputSchema: z.record(z.string(), z.unknown()), enabled: z.boolean(),
});
export const McpServerSchema = z.strictObject({
  id: McpIdSchema, identity: McpFingerprintSchema, label: z.string().max(100), enabled: z.boolean(),
  status: z.enum(['disabled', 'disconnected', 'connected', 'failed']),
  error: McpErrorSchema.nullable(), tools: z.array(McpToolSchema).max(32),
});
export const McpSnapshotSchema = z.strictObject({ servers: z.array(McpServerSchema).max(8) });
export const McpServerDecisionSchema = z.strictObject({ serverId: McpIdSchema, identity: McpFingerprintSchema, enabled: z.boolean() });
export const McpToolDecisionSchema = z.strictObject({ serverId: McpIdSchema, identity: McpFingerprintSchema, toolIdentity: McpFingerprintSchema, enabled: z.boolean(), vettedReadOnly: z.literal(true) });
export const McpCallSchema = z.strictObject({ serverId: McpIdSchema, toolIdentity: McpFingerprintSchema, arguments: z.record(z.string(), z.unknown()) });
export type McpSnapshot = z.infer<typeof McpSnapshotSchema>;
export type McpTool = z.infer<typeof McpToolSchema>;
export type McpServerDecision = z.infer<typeof McpServerDecisionSchema>;
export type McpToolDecision = z.infer<typeof McpToolDecisionSchema>;
export type McpCall = z.infer<typeof McpCallSchema>;
/** Private owner-only client. Never expose this interface to the model or HTTP. */
export interface McpManagementClient {
  snapshot(): Promise<McpSnapshot>;
  setServer(input: McpServerDecision): Promise<McpSnapshot>;
  setTool(input: McpToolDecision): Promise<McpSnapshot>;
  connect(input: { serverId: string; identity: string }): Promise<McpSnapshot>;
  disconnect(input: { serverId: string; identity: string }): Promise<McpSnapshot>;
}

export const McpListedToolSchema = McpToolSchema.omit({ enabled: true, identity: true }).extend({ serverId: McpIdSchema, toolIdentity: McpFingerprintSchema });
export const McpListResultSchema = z.strictObject({ untrusted: z.literal(true), tools: z.array(McpListedToolSchema).max(256) });
export const McpCallResultSchema = z.strictObject({ untrusted: z.literal(true), isError: z.boolean(), content: z.array(z.strictObject({ type: z.literal('text'), text: z.string().max(48_000) })).max(32) });
export const McpFailureSchema = z.strictObject({ untrusted: z.literal(true), error: McpErrorSchema });
