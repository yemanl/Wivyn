import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { McpServerSchema } from './models.js';

export const McpMutationSchema = z.strictObject({
  /** Connection results after reconciling configured and plugin-provided servers. */
  servers: z.array(McpServerSchema).max(256),
  /** Legacy restart indicator. Live reconciliation returns an empty list. */
  pending: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)).max(256),
  /** Legacy restart indicator. Live reconciliation returns false. */
  stale: z.boolean(),
});
export type McpMutation = z.infer<typeof McpMutationSchema>;

/** MCP servers from `~/.wivyn/mcp.json` and whether each connected. */
export const mcp = defineContract({
  name: 'mcp',
  methods: {
    list: { input: z.strictObject({}), output: z.array(McpServerSchema).max(256) },
    save: { input: z.strictObject({ json: z.string().min(1).max(65_536) }), output: McpMutationSchema },
    remove: { input: z.strictObject({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }), output: McpMutationSchema },
  },
  events: {
    changed: z.strictObject({}),
  },
});
