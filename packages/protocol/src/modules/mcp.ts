import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { McpServerSchema } from './models.js';
/** MCP servers from `~/.wivyn/mcp.json` and whether each connected. */
export const mcp = defineContract({
  name: 'mcp',
  methods: {
    list: { input: z.strictObject({}), output: z.array(McpServerSchema).max(256) },
  },
});
