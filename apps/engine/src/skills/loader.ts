import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import { SkillIdSchema } from '../../../../packages/contracts/src/skills.js';
import type { SkillDiscovery, SkillInstructions, SkillMetadata, SkillsReadPort } from '../../../../packages/contracts/src/skills.js';
import { errorCode, fail, parseMetadata, safeName, SkillError, SKILL_LIMITS } from './metadata.js';
import type { SkillSettingsPort } from './settings.js';
import { validateSettings } from './settings.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const sensitive = (name: string) => name.startsWith('.') || /credential|secret|token|password/i.test(name);
const same = (a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && b.nlink === 1;
const text = (buffer: Buffer) => {
  let value: string;
  try { value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer); } catch { return fail('not_utf8_text'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) return fail('not_utf8_text');
  return value.replace(/\r\n/g, '\n');
};
function budget(signal?: AbortSignal) {
  const end = performance.now() + SKILL_LIMITS.milliseconds;
  return () => { if (signal?.aborted) fail('cancelled'); if (performance.now() > end) fail('limit_exceeded'); };
}
export interface SkillsLoader extends SkillsReadPort {
  setEnabled(id: string, enabled: boolean): Promise<void>;
}
/** Trusted Engine configuration only. Neither a workspace grant nor a model argument. */
export async function createSkillsLoader(rootPath: string, storage: SkillSettingsPort): Promise<SkillsLoader> {
  if (!['darwin', 'linux'].includes(process.platform) || !rootPath || !isAbsolute(rootPath)) return fail('path_denied');
  const configured = resolve(rootPath);
  const root = await realpath(configured).catch(() => fail('path_denied'));
  const initial = await lstat(configured).catch(() => fail('path_denied'));
  if (configured !== root || initial.isSymbolicLink() || !initial.isDirectory() || root === resolve(root, '..') || root.split(sep).filter(Boolean).some(sensitive)) return fail('path_denied');
  const rootIdentity = `${root}:${initial.dev}:${initial.ino}`;
  // shortcut: portable Node lacks openat; this requires a stable local tree without hostile concurrent writers.
  async function checkRoot() {
    const now = await lstat(configured).catch(() => fail('root_changed'));
    if (now.isSymbolicLink() || !now.isDirectory() || now.dev !== initial.dev || now.ino !== initial.ino || await realpath(configured).catch(() => fail('root_changed')) !== root) fail('root_changed');
  }
  async function checked(name: string) {
    if (!safeName(name)) return fail('path_denied');
    await checkRoot();
    const directory = resolve(root, name);
    const dir = await lstat(directory);
    if (!dir.isDirectory() || dir.isSymbolicLink() || await realpath(directory) !== directory) return fail('path_denied');
    const path = resolve(directory, 'SKILL.md');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || await realpath(path) !== path) return fail('path_denied');
    return { path, stat };
  }
  async function file(name: string, full: boolean, check: () => void) {
    check();
    const before = await checked(name);
    if (before.stat.size > SKILL_LIMITS.fileBytes) return fail('limit_exceeded');
    const handle = await open(before.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || !same(before.stat, stat)) return fail('skill_changed');
      const buffer = Buffer.alloc((full ? SKILL_LIMITS.fileBytes : SKILL_LIMITS.headerBytes) + 1);
      let bytes = 0; let headerEnd = -1;
      while (bytes < buffer.length) {
        check();
        const chunk = await handle.read(buffer, bytes, full ? buffer.length - bytes : Math.min(256, buffer.length - bytes), bytes);
        if (!chunk.bytesRead) break;
        bytes += chunk.bytesRead;
        if (!full) {
          const prefix = buffer.subarray(0, bytes);
          const lf = prefix.indexOf('\n---\n', 3); const crlf = prefix.indexOf('\r\n---\r\n', 3);
          if (lf >= 0 || crlf >= 0) { headerEnd = lf >= 0 ? lf + 5 : crlf + 7; break; }
        }
      }
      if ((full ? bytes : (headerEnd < 0 ? bytes : headerEnd)) > (full ? SKILL_LIMITS.fileBytes : SKILL_LIMITS.headerBytes)) return fail('limit_exceeded');
      const after = await checked(name);
      if (!same(stat, await handle.stat()) || !same(stat, after.stat)) return fail('skill_changed');
      check();
      const content = text(buffer.subarray(0, full || headerEnd < 0 ? bytes : headerEnd));
      const end = content.indexOf('\n---\n', 3);
      if (end < 0 || (!full && headerEnd < 0)) return fail('invalid_metadata');
      const header = content.slice(0, end + 5);
      const metadata = parseMetadata(header);
      const id = hash(JSON.stringify([rootIdentity, name, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, header]));
      return { ...metadata, id, instructions: full ? content.slice(end + 5) : undefined };
    } finally { await handle.close(); }
  }
  async function settings() {
    try { return validateSettings(await storage.load()); } catch { return fail('settings_unavailable'); }
  }
  async function discover(check: () => void): Promise<SkillDiscovery> {
    check(); await checkRoot();
    const saved = await settings();
    const result: SkillDiscovery = { schemaVersion: 1, skills: [], errors: [], truncated: false };
    const names = new Set<string>();
    const dir = await opendir(root); let index = 0;
    try {
      while (true) {
        check(); const entry = await dir.read(); if (!entry) break;
        if (++index > SKILL_LIMITS.entries) { result.truncated = true; break; }
        try {
          if (!safeName(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) fail('path_denied');
          const found = await file(entry.name, false, check);
          if (names.has(found.name)) fail('duplicate_skill');
          if (found.name !== entry.name) fail('invalid_metadata');
          names.add(found.name);
          const skill: SkillMetadata = { id: found.id, name: found.name, description: found.description, path: `${entry.name}/SKILL.md`, enabled: saved.enabled.includes(found.id) };
          if (result.skills.length === SKILL_LIMITS.skills || Buffer.byteLength(JSON.stringify([...result.skills, skill])) > SKILL_LIMITS.metadataBytes) { result.truncated = true; break; }
          result.skills.push(skill);
        } catch (error) {
          const code = errorCode(error);
          if (['root_changed', 'cancelled'].includes(code)) throw error;
          if (result.errors.length < SKILL_LIMITS.errors) result.errors.push({ code, entry: index });
          else result.truncated = true;
        }
      }
      await checkRoot(); check();
      result.skills.sort((a, b) => a.name.localeCompare(b.name));
      return result;
    } finally { await dir.close(); }
  }
  async function safe<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); } catch (error) { return fail(errorCode(error)); }
  }
  let queue = Promise.resolve();
  const loader: SkillsLoader = {
    list: signal => safe(() => discover(budget(signal))),
    async read(id, signal): Promise<SkillInstructions> {
      if (!SkillIdSchema.safeParse(id).success) return fail('invalid_request');
      return safe(async () => {
        const check = budget(signal);
        const skill = (await discover(check)).skills.find(item => item.id === id);
        if (!skill) return fail('skill_unavailable');
        if (!skill.enabled) return fail('skill_disabled');
        const full = await file(skill.name, true, check);
        if (full.id !== id) return fail('skill_changed');
        if (!(await settings()).enabled.includes(id)) return fail('skill_disabled');
        return { schemaVersion: 1, untrusted: true, skill, instructions: full.instructions! };
      });
    },
    setEnabled(id, enabled) {
      if (!SkillIdSchema.safeParse(id).success || typeof enabled !== 'boolean') return Promise.reject(new SkillError('invalid_request'));
      const operation = queue.then(() => safe(async () => {
        if (enabled && !(await discover(budget())).skills.some(item => item.id === id)) return fail('skill_unavailable');
        const saved = await settings();
        const next = saved.enabled.filter(key => key !== id);
        if (enabled) next.push(id);
        if (next.length > SKILL_LIMITS.skills) return fail('limit_exceeded');
        try { await storage.save({ schemaVersion: 1, enabled: next }); } catch { return fail('settings_unavailable'); }
      }));
      queue = operation.catch(() => {});
      return operation;
    },
  };
  return loader;
}
