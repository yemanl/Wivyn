import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { PROCESS_LIMITS, type Process } from '@wivyn/protocol';
import { OutputBuffer, plainText } from './output.js';

/** The shell the `bash` tool runs, so a command behaves the same in the background. */
const SHELL = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
/** How long a process gets to end after SIGTERM before it and everything it started are killed outright. */
const GRACE_MS = 2000;

/** Send `signal` to the process group `pid` leads: the process and everything it started. Gone already is fine. */
export function signalGroup(pid: number, signal: NodeJS.Signals) {
  try { process.kill(-pid, signal); } catch { /* No such group. */ }
}

/** Whether `promise` settles within `ms`. Rejects when `signal` aborts first. */
export async function within(promise: Promise<void>, ms: number, signal?: AbortSignal) {
  const timer = new AbortController();
  try {
    return await Promise.race([promise.then(() => true), pause(ms, false, { signal: signal ? AbortSignal.any([timer.signal, signal]) : timer.signal })]);
  } finally {
    timer.abort();
  }
}

/** The environment a background command gets: the owner's, asking programs for plain output. */
function environment(): NodeJS.ProcessEnv {
  const { FORCE_COLOR: _color, ...env } = process.env;
  return { ...env, NO_COLOR: '1' };
}

export type ProcessOrigin = {
  readonly childConversationId?: string | undefined;
  readonly rootRequestId?: string | undefined;
  readonly taskCallId?: string | undefined;
};

/**
 * A command running in the background in its own process group, its output kept in an `OutputBuffer`. When the command
 * ends, so does everything it started; `kill` ends them all at once.
 */
export class BackgroundProcess {
  readonly id = `p-${randomBytes(4).toString('hex')}`;
  readonly startedAt = new Date();
  readonly output = new OutputBuffer(PROCESS_LIMITS.buffer);
  /** Settles once the process has ended and its output is all in. */
  readonly ended: Promise<void>;
  readonly pid: number | undefined;
  /** Where Wivyn has read the output to. */
  read = 0;
  #status: Process['status'] = 'running';
  #exitCode: number | null = null;
  #signal: string | null = null;
  #endedAt: Date | null = null;
  #killing: Promise<void> | undefined;

  constructor(
    readonly owner: string,
    readonly command: string,
    readonly cwd: string,
    readonly origin: ProcessOrigin,
    on: { output(): void; ended(): void },
  ) {
    const child = spawn(SHELL, ['-c', command], { cwd, detached: true, env: environment(), stdio: ['ignore', 'pipe', 'pipe'] });
    this.pid = child.pid;
    const streams = [[child.stdout, plainText()], [child.stderr, plainText()]] as const;
    for (const [stream, text] of streams) stream.on('data', (chunk: Buffer) => { this.output.append(text.write(chunk)); on.output(); });
    let exit: { code: number | null; signal: string | null } | undefined;
    child.once('exit', (code, signal) => {
      exit = { code, signal };
      if (this.pid) signalGroup(this.pid, 'SIGKILL');
    });
    child.once('error', error => { if (!this.pid) this.output.append(`${error.message}\n`); });
    this.ended = new Promise(resolve => child.once('close', (code, signal) => {
      for (const [, text] of streams) this.output.append(text.end());
      const ending = exit ?? { code, signal };
      this.#status = this.#killing ? 'killed' : 'exited';
      this.#exitCode = ending.code;
      this.#signal = ending.signal;
      this.#endedAt = new Date();
      resolve();
      on.ended();
    }));
  }

  get running() { return this.#status === 'running'; }

  describe(): Process {
    return {
      id: this.id, command: this.command, cwd: this.cwd, status: this.#status, exitCode: this.#exitCode, signal: this.#signal,
      startedAt: this.startedAt.toISOString(), endedAt: this.#endedAt?.toISOString() ?? null,
    };
  }

  /** Ends the process and everything it started: SIGTERM, then SIGKILL after a grace period. */
  kill(): Promise<void> {
    if (!this.running || !this.pid) return this.ended;
    const pid = this.pid;
    this.#killing ??= (async () => {
      signalGroup(pid, 'SIGTERM');
      if (await within(this.ended, GRACE_MS)) return;
      signalGroup(pid, 'SIGKILL');
      if (!(await within(this.ended, GRACE_MS))) {
        this.#killing = undefined;
        throw new Error('Child process termination timed out');
      }
    })();
    return this.#killing;
  }
}

/**
 * The background processes of every conversation, in start order. A conversation runs at most
 * `PROCESS_LIMITS.running` at once and keeps its latest `PROCESS_LIMITS.kept` ended ones to read.
 */
export function processTable(on: { changed(owner: string): void; output(job: BackgroundProcess): void }) {
  const jobs: BackgroundProcess[] = [];
  const prune = (owner: string) => {
    const ended = jobs.filter(job => job.owner === owner && !job.running);
    for (const job of ended.slice(0, -PROCESS_LIMITS.kept)) jobs.splice(jobs.indexOf(job), 1);
  };
  return {
    start(owner: string, command: string, cwd: string, origin: ProcessOrigin = {}) {
      if (jobs.filter(job => job.owner === owner && job.running).length >= PROCESS_LIMITS.running) {
        throw new Error(`This conversation already has ${PROCESS_LIMITS.running} processes running. Kill one it no longer needs first.`);
      }
      const job: BackgroundProcess = new BackgroundProcess(owner, command, cwd, origin, {
        output: () => on.output(job),
        ended: () => { prune(owner); on.changed(owner); },
      });
      jobs.push(job);
      on.changed(owner);
      return job;
    },
    find: (owner: string, id: string) => jobs.find(job => job.owner === owner && job.id === id),
    /** A conversation's processes, newest first. */
    list: (owner: string) => jobs.filter(job => job.owner === owner).reverse(),
    running: () => jobs.filter(job => job.running),
    hasRunning: (owner: string) => jobs.some(job => job.owner === owner && job.running),
    /** Stops only background processes started by `childConversationId`, leaving parent processes untouched. */
    killForChild: async (childConversationId: string) => {
      const matching = jobs.filter(job => job.running && job.origin.childConversationId === childConversationId);
      await Promise.all(matching.map(job => job.kill()));
    },
    close: async () => { await Promise.all(jobs.map(job => job.kill())); },
  };
}
export type ProcessTable = ReturnType<typeof processTable>;
