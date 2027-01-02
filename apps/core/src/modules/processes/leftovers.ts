import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { systemNow } from '../../runtime/clock.js';
import { ownGroup } from '../../runtime/shell.js';

/** A process group the core leads: its leader's pid and when it started, in epoch milliseconds. */
export type Leader = { pid: number; startedAt: number; tty?: boolean | undefined };
const LeadersSchema = z.array(z.strictObject({ pid: z.number().int().positive(), startedAt: z.number(), tty: z.boolean().optional() }));
/** `ps` reports whole seconds, and the clock read at spawn is a moment late. */
const SLACK_MS = 5000;

/** Saves the groups running now, so a start after the core died without closing can end them. */
export async function remember(file: string, leaders: readonly Leader[]) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(leaders));
  await rename(temporary, file);
}

/**
 * Ends what a the core that died without closing left running: each saved group whose leader is still the process
 * that started then, so a pid the system has since reused is left alone.
 */
export async function endLeftovers(file: string, now: () => number = systemNow) {
  const saved = await readFile(file, 'utf8').then(text => LeadersSchema.parse(JSON.parse(text)), () => []);
  for (const leader of saved) if (await stillRunning(leader, now)) await ownGroup(leader.pid, leader.tty)();
  await rm(file, { force: true });
}

async function stillRunning({ pid, startedAt }: Leader, now: () => number) {
  const elapsed = await new Promise<string | null>(resolve => {
    execFile('ps', ['-o', 'etime=', '-p', String(pid)], (error, stdout) => resolve(error ? null : stdout.trim()));
  });
  const seconds = elapsed === null ? null : secondsOf(elapsed);
  return seconds !== null && Math.abs(now() - seconds * 1000 - startedAt) < SLACK_MS;
}

/** A `ps` elapsed time, `[[dd-]hh:]mm:ss`, in seconds; null for anything else. */
export function secondsOf(elapsed: string) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(elapsed);
  if (!match) return null;
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}
