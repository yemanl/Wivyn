import { Cable } from 'lucide-react';
import type { PergolaVine } from '../types';
import { McpSection } from './McpSection';

export const mcpVine: PergolaVine = {
  name: 'mcp',
  settings: [{ id: 'mcp', label: 'MCP', icon: Cable, Section: McpSection }],
};
