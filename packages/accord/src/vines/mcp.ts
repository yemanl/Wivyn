import { z } from 'zod';
import { defineContract } from '../contract.js';
import { McpServerSchema } from '../settings.js';

/** MCP servers from `~/.wivyn/mcp.json` and whether each connected. */
export const mcp = defineContract({
  name: 'mcp',
  methods: {
    list: { input: z.strictObject({}), output: z.array(McpServerSchema).max(256) },
  },
});
