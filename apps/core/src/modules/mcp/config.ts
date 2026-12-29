import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ModuleError, type McpTransportKind } from '@wivyn/protocol';
import type { McpConfig, ServerEntry } from './types.js';

export const SERVER_NAME_RE = /^[\p{L}\p{N}_-]{1,64}$/u;

export const serverNameSchema = z.string().regex(SERVER_NAME_RE);

const stdioServerSchema = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().optional(),
  description: z.string().max(2_000).optional(),
});

const httpServerSchema = z.strictObject({
  url: z.url(),
  headers: z.record(z.string(), z.string()).default({}),
  description: z.string().max(2_000).optional(),
});

export const serverEntrySchema = z.union([stdioServerSchema, httpServerSchema]);
export const serversMapSchema = z.record(serverNameSchema, serverEntrySchema);
export const mcpConfigSchema = z.strictObject({
  mcpServers: serversMapSchema.default({}),
});

export function transportKindOf(entry: ServerEntry): McpTransportKind {
  return 'url' in entry ? 'http' : 'stdio';
}

export async function readConfig(home: string): Promise<McpConfig> {
  try {
    const raw = await readFile(join(home, 'mcp.json'), 'utf8');
    return mcpConfigSchema.parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return mcpConfigSchema.parse({});
    }
    throw new ModuleError('invalid_mcp_config');
  }
}

export function parsePastedServers(json: string): Record<string, ServerEntry> {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ModuleError('invalid_mcp_config');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ModuleError('invalid_mcp_config');
  }
  if ('mcpServers' in raw) {
    const parsed = mcpConfigSchema.safeParse(raw);
    if (!parsed.success || Object.keys(parsed.data.mcpServers).length === 0) {
      throw new ModuleError('invalid_mcp_config');
    }
    return parsed.data.mcpServers;
  }
  const parsed = serversMapSchema.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    throw new ModuleError('invalid_mcp_config');
  }
  return parsed.data;
}

/** Atomically persists raw connector configuration (`0600`). Never resolves `${VAR}` references to disk. */
export async function writeConfig(home: string, mcpServers: Record<string, ServerEntry>): Promise<void> {
  const path = join(home, 'mcp.json');
  const temporary = `${path}.${randomUUID()}`;
  await writeFile(temporary, JSON.stringify({ mcpServers }, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
  await rename(temporary, path);
}
