import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const McpServerStatusSchema = z.enum([
  'connected',
  'connecting',
  'needs_auth',
  'degraded',
  'disconnected',
  'error',
]);
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

export const McpTransportKindSchema = z.enum(['stdio', 'http']);
export type McpTransportKind = z.infer<typeof McpTransportKindSchema>;

export const McpServerSchema = z.strictObject({
  name: z.string().max(200),
  description: z.string().max(2000),
  status: McpServerStatusSchema,
  transport: McpTransportKindSchema.optional(),
  toolCount: z.number().int().nonnegative(),
  schemaVersion: z.string().max(64).nullable(),
  lastCheckedAt: z.iso.datetime().nullable(),
  lastLatencyMs: z.number().int().nonnegative().nullable(),
  lastError: z.string().max(500).nullable(),
  authHint: z.string().max(300).nullable(),
  icon: z.string().max(65_536).optional(),
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const McpMutationSchema = z.strictObject({
  /** Connection results after reconciling configured servers. */
  servers: z.array(McpServerSchema).max(256),
});
export type McpMutation = z.infer<typeof McpMutationSchema>;

const McpServerNameSchema = z.string().regex(/^[\p{L}\p{N}_-]{1,64}$/u);

/** MCP connectors from the active home’s `mcp.json` and their live health state. */
export const mcp = defineContract({
  name: 'mcp',
  methods: {
    list: { input: z.strictObject({}), output: z.array(McpServerSchema).max(256) },
    save: { input: z.strictObject({ json: z.string().min(1).max(65_536) }), output: McpMutationSchema },
    remove: { input: z.strictObject({ name: McpServerNameSchema }), output: McpMutationSchema },
    reconnect: { input: z.strictObject({ name: McpServerNameSchema.optional() }), output: McpMutationSchema },
  },
  events: {
    changed: z.strictObject({}),
  },
});
