import { mcp } from '@wivyn/accord';
import { vineClient } from '@/lib/bridge';

/** MCP's methods, called over the channel. */
export const mcpClient = vineClient(mcp);
