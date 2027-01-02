import { execFile } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

export const shellEnv = { FORCE_COLOR: undefined, NO_COLOR: '1', PAGER: 'cat', GIT_PAGER: 'cat', TERM: 'dumb' };

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try { process.kill(-pid, signal); return true; } catch { return false; }
}

// Job control can put each pipeline on a different process group in the same PTY.
async function terminalGroups(pid: number) {
  const groups = new Set([pid]);
  const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,pgid=,tty=']).catch(() => ({ stdout: '' }));
  const rows = stdout.trim().split('\n').map(line => line.trim().split(/\s+/));
  const tty = rows.find(row => Number(row[0]) === pid)?.[2];
  if (tty && /^(?:tty|pts\/)/.test(tty)) {
    for (const [, group, terminal] of rows) {
      if (terminal === tty && Number(group) > 1) groups.add(Number(group));
    }
  }
  return groups;
}

/** One cleanup shared by abort, exit and close, even when the leader exits before its descendants. */
export function ownGroup(pid: number, tty = false) {
  let pending: Promise<void> | undefined;
  async function terminate() {
    const groups = tty ? await terminalGroups(pid) : new Set([pid]);
    for (const group of groups) if (!signalGroup(group, 'SIGTERM')) groups.delete(group);
    for (let i = 0; groups.size && i < 40; i++) {
      await pause(50);
      for (const group of groups) if (!signalGroup(group, 0)) groups.delete(group);
    }
    for (const group of groups) signalGroup(group, 'SIGKILL');
  }
  return () => pending ??= terminate();
}
