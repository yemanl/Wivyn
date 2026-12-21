import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { McpServerSchema } from './models.js';

export const McpMutationSchema = z.strictObject({
  /** Connection results after reconciling configured servers. */
  servers: z.array(McpServerSchema).max(256),
});
export type McpMutation = z.infer<typeof McpMutationSchema>;

const McpServerNameSchema = z.string().regex(/^[\p{L}\p{N}_-]{1,64}$/u);

/** MCP servers from the active home’s `mcp.json` and whether each connected. */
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
