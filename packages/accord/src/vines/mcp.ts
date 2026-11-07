import { z } from 'zod';
import { defineContract } from '../contract.js';
import { VineStatusSchema } from '../settings.js';

/** MCP servers from `~/.wivyn/mcp.json` and whether each connected. */
export const mcp = defineContract({
  name: 'mcp',
  methods: {
    list: { input: z.strictObject({}), output: z.array(VineStatusSchema).max(256) },
  },
});
