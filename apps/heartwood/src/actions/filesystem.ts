import { constants } from 'node:fs';
import { lstat, open, realpath, link, rename, unlink } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { workspaceTools } from '../workspace-tools.js';
import { ACTION_LIMITS, checkedText, fail, hash } from './domain.js';
import type { ActionProposal } from './domain.js';

export interface WorkspaceGrant { root: string; identity: string }
export interface WorkspacePolicy {
  /** Trusted Engine-only source of the CURRENT existing database-bound read grant. Undefined means revoked. */
  currentGrant(): Promise<WorkspaceGrant | undefined>;
  dataDirectory: string;
}
const identity = (s: BigIntStats) => `${s.dev}:${s.ino}`;
const version = (s: BigIntStats) => `${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const sensitive = (name: string) => name.startsWith('.') || /credential|secret|token|password|id_rsa|id_ed25519/i.test(name) || /\.(?:db|sqlite\d*|db3|pem|key|p12|pfx|keystore)(?:-(?:wal|shm)|-journal)?$/i.test(name);
export function pathParts(path: string) {
  if (!path || path.length > 512 || isAbsolute(path) || /[\\:%\x00-\x1f\x7f]/.test(path)) return fail('policy_denied');
  const parts = path.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.endsWith('.') || p.endsWith(' ') || sensitive(p))) fail('policy_denied');
  return parts;
}
export function createActionFilesystem(policy: WorkspacePolicy) {
  async function locate(path: string, expectedWorkspace?: string, expectedParent?: string) {
    const parts = pathParts(path);
    const grant = await policy.currentGrant();
    if (!grant || !['darwin', 'linux'].includes(process.platform)) return fail('policy_denied');
    // Reuse the existing root/data exclusion and sensitive-root policy without registering its tools.
    let verified: Awaited<ReturnType<typeof workspaceTools>>;
    try { verified = await workspaceTools(grant.root, policy.dataDirectory); } catch { return fail('policy_denied'); }
    if (!verified || verified.identity !== grant.identity || (expectedWorkspace !== undefined && expectedWorkspace !== grant.identity) || await realpath(grant.root) !== grant.root) return fail('policy_denied');
    let parent = grant.root;
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part);
      const stat = await lstat(parent, { bigint: true });
      if (stat.isSymbolicLink() || !stat.isDirectory() || await realpath(parent) !== parent) return fail('policy_denied');
    }
    const parentIdentity = identity(await lstat(parent, { bigint: true }));
    if (expectedParent !== undefined && expectedParent !== parentIdentity) return fail('target_changed');
    return { target: join(parent, parts.at(-1)!), parentIdentity, workspaceIdentity: grant.identity };
  }
  async function inspect(path: string, workspace?: string, parent?: string) {
    const location = await locate(path, workspace, parent);
    let before: BigIntStats;
    try { before = await lstat(location.target, { bigint: true }); } catch (error) {
      if (missing(error)) return { ...location, baseline: null, text: null };
      throw error;
    }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) return fail('policy_denied');
    const handle = await open(location.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const start = await handle.stat({ bigint: true });
      if ((start.mode & 0o7000n) !== 0n) return fail('policy_denied');
      if (!start.isFile() || start.nlink !== 1n || identity(start) !== identity(before) || version(start) !== version(before)) return fail('target_changed');
      if (start.size > BigInt(ACTION_LIMITS.bytes)) return fail('policy_denied');
      const buffer = Buffer.alloc(ACTION_LIMITS.bytes + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const read = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
        if (!read.bytesRead) break;
        bytes += read.bytesRead;
      }
      if (bytes > ACTION_LIMITS.bytes) return fail('policy_denied');
      let text: string;
      try { text = checkedText(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytes))); } catch { return fail('policy_denied'); }
      const end = await handle.stat({ bigint: true });
      const named = await lstat((await locate(path, workspace, parent)).target, { bigint: true });
      if (identity(end) !== identity(named) || version(start) !== version(end) || version(end) !== version(named) || named.nlink !== 1n || named.isSymbolicLink()) return fail('target_changed');
      return { ...location, text, baseline: { digest: hash(buffer.subarray(0, bytes)), identity: identity(end), version: version(end), mode: Number(end.mode) & 0o777 } };
    } finally { await handle.close(); }
  }
  function stagePath(p: ActionProposal, target: string) { return join(dirname(target), `.wivyn-action-${p.proposalId}.tmp`); }
  return {
    inspect,
    async stage(p: ActionProposal) {
      const { target } = await locate(p.path, p.workspaceIdentity, p.parentIdentity);
      const handle = await open(stagePath(p, target), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        await handle.writeFile(p.content, 'utf8');
        // Preserve ordinary access bits only; never propagate setuid/setgid/sticky bits.
        if (p.baseline) await handle.chmod(p.baseline.mode & 0o777);
        await handle.sync();
        return identity(await handle.stat({ bigint: true }));
      } finally { await handle.close(); }
    },
    async publish(p: ActionProposal, stagedIdentity: string, beforeMutation: () => void): Promise<void> {
      const observed = await inspect(p.path, p.workspaceIdentity, p.parentIdentity);
      if (JSON.stringify(observed.baseline) !== JSON.stringify(p.baseline)) return fail('target_changed');
      const staging = stagePath(p, observed.target);
      const staged = await open(staging, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await staged.stat({ bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || identity(stat) !== stagedIdentity || stat.size > BigInt(ACTION_LIMITS.bytes)) return fail('policy_denied');
        const bytes = Buffer.alloc(ACTION_LIMITS.bytes + 1);
        let length = 0;
        while (length < bytes.length) {
          const read = await staged.read(bytes, length, bytes.length - length, length);
          if (!read.bytesRead) break;
          length += read.bytesRead;
        }
        const end = await staged.stat({ bigint: true });
        const named = await lstat(staging, { bigint: true });
        if (hash(bytes.subarray(0, length)) !== p.proposedDigest || version(stat) !== version(end) || version(end) !== version(named) ||
            identity(named) !== stagedIdentity || named.isSymbolicLink() || named.nlink !== 1n) return fail('policy_denied');
      } finally { await staged.close(); }
      const final = await inspect(p.path, p.workspaceIdentity, p.parentIdentity);
      if (JSON.stringify(final.baseline) !== JSON.stringify(p.baseline)) return fail('target_changed');
      // shortcut: Node lacks portable openat/renameat; only stable user-controlled local trees are supported.
      beforeMutation();
      if (p.operation === 'create_text') {
        await link(staging, observed.target); // Exclusive publication: never overwrite an existing name.
        await unlink(staging);
      } else await rename(staging, observed.target);
      const directory = await open(dirname(observed.target), constants.O_RDONLY | constants.O_DIRECTORY);
      try { await directory.sync(); } finally { await directory.close(); }
      const after = await inspect(p.path, p.workspaceIdentity, p.parentIdentity);
      if (after.baseline?.identity !== stagedIdentity || after.baseline.digest !== p.proposedDigest) return fail('target_changed');
    },
  };
}
export type ActionFilesystem = ReturnType<typeof createActionFilesystem>;
