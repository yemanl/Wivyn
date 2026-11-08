import { implement, mcp } from '@wivyn/accord';

/** No MCP servers. */
export default implement(mcp, { async list() { return []; } });
