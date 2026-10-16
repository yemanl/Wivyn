import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { z } from 'zod';
import { McpIdSchema, type McpErrorCode } from '../../../../packages/contracts/src/mcp.js';

export const LIMITS = { servers: 8, tools: 32, wireBytes: 65_536, inputBytes: 8_192, outputBytes: 48_000, schemaBytes: 8_192, timeoutMs: 2_000, shutdownMs: 300 } as const;
export class McpError extends Error { constructor(readonly code: McpErrorCode) { super(code); } }
export const fail = (code: McpErrorCode): never => { throw new McpError(code); };
export const codeOf = (error: unknown): McpErrorCode => error instanceof McpError ? error.code : 'unavailable';
export function boundedJson(value: unknown, bytes: number): string {
  let text: string;
  try { text = JSON.stringify(value); } catch { return fail('invalid_request'); }
  if (!text! || Buffer.byteLength(text) > bytes) return fail('limit_exceeded');
  return text;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const configSchema = z.strictObject({
  id: McpIdSchema, label: z.string().min(1).max(100), executable: z.string().max(1024),
  args: z.array(z.string().max(1024)).max(32), cwd: z.string().max(1024),
  env: z.partialRecord(z.enum(['LANG', 'LC_ALL', 'TZ']), z.string().max(128)).default({}),
});
export type McpServerConfig = z.input<typeof configSchema>;
export type CheckedConfig = z.output<typeof configSchema>;
export function checkConfig(input: McpServerConfig): CheckedConfig {
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) return fail('invalid_request');
  const c = parsed.data;
  if (!isAbsolute(c.executable) || !isAbsolute(c.cwd) || /[\x00-\x1f]/.test(c.executable + c.cwd + c.args.join('')) ||
    /^(?:.*sh|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh|npx|npm|pnpm|yarn|bunx|uvx)$/i.test(basename(c.executable)) ||
    c.args.some(arg => /^(?:-e|-c|--eval|--interactive|--require|--import)(?:=|$)/.test(arg))) return fail('invalid_request');
  if (/^(?:node|python[0-9.]*)(?:\.exe)?$/i.test(basename(c.executable)) && (!c.args[0] || !isAbsolute(c.args[0]) || c.args[0].startsWith('-'))) return fail('invalid_request');
  return c;
}
async function fileIdentity(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 160_000_000 || await realpath(path) !== path) return fail('identity_changed');
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > 160_000_000) return fail('limit_exceeded');
    hash.update(chunk);
  }
  const after = await lstat(path);
  if (bytes !== stat.size || after.ino !== stat.ino || after.dev !== stat.dev || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.isSymbolicLink()) return fail('identity_changed');
  return { path, sha256: hash.digest('hex'), dev: stat.dev, ino: stat.ino, mode: stat.mode };
}
async function inspectServerIdentity(c: CheckedConfig) {
  const cwd = await lstat(c.cwd);
  if (!cwd.isDirectory() || cwd.isSymbolicLink() || await realpath(c.cwd) !== c.cwd) return fail('identity_changed');
  const executable = await fileIdentity(c.executable);
  if (!(executable.mode & 0o111)) return fail('identity_changed');
  const files = [];
  for (const arg of c.args) if (isAbsolute(arg)) files.push(await fileIdentity(arg));
  return fingerprint({ config: c, executable, files, cwd: { dev: cwd.dev, ino: cwd.ino } });
}
export function sanitize(text: string, secrets: readonly string[]) {
  let result = text;
  for (const secret of secrets) if (secret) result = result.split(secret).join('[redacted]');
  return result.replace(/\b(?:sk-[\w-]{8,}|Bearer\s+[^\s"<>]+)\b/gi, '[redacted]')
    .replace(/(?:\/[^\s"<>]+){2,}/g, '[path]')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
}

export async function serverIdentity(c: CheckedConfig) {
  try { return await inspectServerIdentity(c); } catch (error) { if (error instanceof McpError) throw error; return fail('identity_changed'); }
}
