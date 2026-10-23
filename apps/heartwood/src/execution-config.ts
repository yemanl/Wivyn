import { z } from 'zod';
import type { WebPorts } from './web/extension.js';
import { checkConfig } from './mcp/policy.js';
import type { McpServerConfig } from './mcp/index.js';

export class ExecutionConfigurationError extends Error {
  readonly code = 'web_configuration_required';
  constructor() { super('Web requires explicit enablement, brave provider and an Engine API key.'); }
}

/** Trusted startup configuration only; no endpoint/executable authority crosses IPC. */
export function executionFromEnvironment(env: NodeJS.ProcessEnv = process.env): { web?: WebPorts; mcpServers: McpServerConfig[] } {
  const mcpServers = z.array(z.unknown()).max(8).parse(JSON.parse(env.WIVYN_MCP_SERVERS ?? '[]')).map(value => checkConfig(value as McpServerConfig));
  if (env.WIVYN_WEB_ENABLED === undefined || env.WIVYN_WEB_ENABLED === '0') return { mcpServers };
  if (env.WIVYN_WEB_ENABLED !== '1' || env.WIVYN_WEB_PROVIDER !== 'brave' || !env.WIVYN_WEB_API_KEY?.trim()) throw new ExecutionConfigurationError();
  const key = env.WIVYN_WEB_API_KEY.trim();
  return { mcpServers, web: { enabled: () => true, search: { id: 'brave', async search(input, signal) {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', input.query); url.searchParams.set('count', String(input.limit));
    const response = await fetch(url, { signal, redirect: 'error', headers: { Accept: 'application/json', 'X-Subscription-Token': key } });
    if (!response.ok || !response.body) throw new Error('Search unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = []; let bytes = 0;
    try { while (true) { const chunk = await reader.read(); if (chunk.done) break; bytes += chunk.value.length; if (bytes > 262_144) throw new Error('Search limit'); chunks.push(chunk.value); } }
    finally { await reader.cancel(); }
    const result = z.object({ web: z.object({ results: z.array(z.object({ url: z.string(), title: z.string(), description: z.string().optional() })).max(20) }).optional() }).parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
    const sources = result.web?.results ?? [];
    return { sources: sources.slice(0, input.limit).map(s => ({ url: s.url, title: s.title, snippet: s.description ?? '' })), truncated: sources.length > input.limit };
  } } } };
}
