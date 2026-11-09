import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';

/** Where each kind of memory lives in the Wivyn home (ADR-0018). */
export type MemoryPaths = {
  /** Who the owner is. In every prompt. */
  readonly user: string;
  /** Curated long-term facts. In every prompt. */
  readonly memory: string;
  /** This project's conventions, commands and pitfalls; null outside a project. In that project's prompts. */
  readonly project: string | null;
  /** The folder of daily notes. */
  readonly notes: string;
  /** Today's note, in local time. Searched, never in the prompt. */
  readonly today: string;
  /** Vesper's log of what it changed and why. */
  readonly vesper: string;
};

/**
 * A project's folder name: the base name of its canonical directory, a dash, and the first eight hex digits of the
 * SHA-256 of that path. Two projects with one name stay apart; a moved project starts a new memory.
 */
export function projectKey(cwd: string): string {
  return `${basename(cwd) || 'root'}-${createHash('sha256').update(cwd).digest('hex').slice(0, 8)}`;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** `YYYY-MM-DD` in local time. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `HH:MM` in local time. */
export function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The memory files for a conversation in `cwd`, or outside any project. */
export function memoryPaths(home: string, cwd: string | undefined, now = new Date()): MemoryPaths {
  const notes = join(home, 'memory');
  return {
    user: join(home, 'USER.md'),
    memory: join(home, 'MEMORY.md'),
    project: cwd ? join(home, 'projects', projectKey(cwd), 'MEMORY.md') : null,
    notes,
    today: join(notes, `${localDay(now)}.md`),
    vesper: join(home, 'VESPER.md'),
  };
}
