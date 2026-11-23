import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { ChangesetDraft, Rejection } from '../../runtime/mind.js';
export const GIT_STATUS_TIMEOUT_MS = 1000;
export const EXPLORATION_OBSERVATION_SCHEMA = `CREATE TABLE exploration_observations(job_id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,request_id TEXT NOT NULL,cwd TEXT NOT NULL,before_json TEXT NOT NULL,at INTEGER NOT NULL);`;
const execute = promisify(execFile);
export type GitSummary = { hash: string; entries: number; sample: readonly string[] };
export async function gitStatus(directory: string, command = 'git'): Promise<GitSummary | null> {
  try {
    const { stdout } = await execute(
      command,
      [
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
      ],
      {
        cwd: directory,
        timeout: GIT_STATUS_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        encoding: 'buffer',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
    );
    const records = stdout.toString('utf8').split('\0').filter(Boolean),
      sample: string[] = [];
    let entries = 0;
    for (let index = 0; index < records.length; index++) {
      const record = records[index]!;
      entries++;
      if (sample.length < 6) sample.push(record.slice(0, 140));
      if (record.slice(0, 2).includes('R') || record.slice(0, 2).includes('C')) index++;
    }
    return { hash: createHash('sha256').update(stdout).digest('hex'), entries, sample };
  } catch {
    return null;
  }
}
async function statuses(directories: readonly string[]) {
  const result: Record<string, GitSummary | null> = {};
  // Bound subprocess fanout without holding the core's event loop while git scans projects.
  for (let index = 0; index < directories.length; index += 4)
    await Promise.all(
      directories.slice(index, index + 4).map(async directory => {
        result[directory] = await gitStatus(directory);
      }),
    );
  return result;
}
async function drafts(cwd: string) {
  const result: { path: string; hash: string }[] = [];
  async function visit(directory: string) {
    const info = await lstat(directory).catch(() => null);
    if (!info?.isDirectory() || info.isSymbolicLink()) return;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name === 'SKILL.md') {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        result.push({ path: relative(cwd, path), hash: hash.digest('hex') });
      }
    }
  }
  await visit(join(cwd, 'skills'));
  return result;
}
export function explorationObservation(
  db: DatabaseSync,
  ctx: ModuleContext,
  log: {
    commit(
      draft: ChangesetDraft,
    ): { rejected: readonly Rejection[] } | Promise<{ rejected: readonly Rejection[] }>;
  },
) {
  async function finish(jobId: string) {
    const observation = db.prepare('SELECT * FROM exploration_observations WHERE job_id=?').get(jobId);
    if (!observation) return;
    const before = JSON.parse(String(observation.before_json)) as Record<string, GitSummary | null>;
    const after = await statuses(Object.keys(before));
    for (const [project, summary] of Object.entries(before)) {
      const current = after[project];
      if (!summary || !current || summary.hash === current.hash) continue;
      const id =
        'escape:' +
        createHash('sha256')
          .update(JSON.stringify([jobId, observation.request_id, project, summary.hash, current.hash]))
          .digest('hex');
      const detail = {
        reason: 'project_status_changed_during_exploration',
        project,
        conversationId: String(observation.conversation_id),
        requestId: String(observation.request_id),
        before: JSON.stringify(summary),
        after: JSON.stringify(current),
      };
      if (
        db
          .prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)')
          .run(id, 'escape', JSON.stringify(detail), ctx.now()).changes
      )
        ctx.emit('changed', {});
    }
    if (ctx.has('emotion'))
      for (const draft of await drafts(String(observation.cwd))) {
        const id =
          'skill-draft:' +
          createHash('sha256')
            .update(JSON.stringify([observation.cwd, draft.path, draft.hash]))
            .digest('hex');
        if (db.prepare('SELECT 1 FROM changesets WHERE id=?').get(id)) continue;
        const turn = {
          conversationId: String(observation.conversation_id),
          requestId: String(observation.request_id),
        };
        const op = ctx
          .use('emotion')
          .concern(
            {
              id: randomUUID(),
              summary: `I have a Skill draft I want to show you: ${join(String(observation.cwd), draft.path)}.`,
              whenToSurface: 'Skill draft',
              horizonAt: ctx.now(),
              intensity: 0.6,
              status: 'open',
              turn,
            },
            ctx.now(),
          );
        const result = await log.commit({
          id,
          origin: 'explore',
          kind: 'skill_draft',
          turn,
          summary: 'A sandbox Skill draft to show',
          ops: [op],
        });
        if (result.rejected.length) throw new Error('skill_draft_concern_rejected');
      }
    db.prepare('DELETE FROM exploration_observations WHERE job_id=?').run(jobId);
  }
  return {
    finish,
    async begin(jobId: string, conversationId: string, requestId: string, cwd: string) {
      await finish(jobId);
      const directories = await ctx.use('conversations').projectDirectories();
      const before = await statuses(directories);
      db.prepare('INSERT INTO exploration_observations VALUES (?,?,?,?,?,?)').run(
        jobId,
        conversationId,
        requestId,
        cwd,
        JSON.stringify(before),
        ctx.now(),
      );
    },
    async recover() {
      for (const row of db.prepare('SELECT job_id FROM exploration_observations ORDER BY at,job_id').all())
        await finish(String(row.job_id));
    },
  };
}
