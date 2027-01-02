import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { PROCESS_LIMITS, type Process } from '@wivyn/protocol';
import { createRequire } from 'node:module';
import { constants } from 'node:os';
import type { IPty } from 'node-pty';
import { ownGroup, shellEnv } from '../../runtime/shell.js';
import { HeadTail, OutputBuffer, plainText } from './output.js';

/** The shell the `bash` tool runs, so a command behaves the same in the background. */
const SHELL = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
/** Whether `promise` settles within `ms`. Rejects when `signal` aborts first. */
export async function within(promise: Promise<void>, ms: number, signal?: AbortSignal) {
  const timer = new AbortController();
  try {
    return await Promise.race([promise.then(() => true), pause(ms, false, { signal: signal ? AbortSignal.any([timer.signal, signal]) : timer.signal })]);
  } finally {
    timer.abort();
  }
}

export type ProcessOrigin = {
  readonly tty?: boolean;
  readonly timeout?: number | undefined;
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
  readonly model = new HeadTail(16_000);
  #terminal: IPty | undefined;
  #release: () => Promise<void>;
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
    const env: NodeJS.ProcessEnv = { ...process.env, ...shellEnv };
    delete env.FORCE_COLOR;
    const append = (text: string) => {
      if (!text) return;
      this.output.append(text);
      this.model.append(text);
      on.output();
    };
    let done!: () => void;
    this.ended = new Promise(resolve => { done = resolve; });
    const finish = async (code: number | null, signal: string | null) => {
      clearTimeout(timer);
      await this.#release();
      this.#status = this.#killing ? 'killed' : 'exited';
      this.#exitCode = code;
      this.#signal = signal;
      this.#endedAt = new Date();
      done();
      on.ended();
    };
    if (origin.tty) {
      const pty = createRequire(import.meta.url)('node-pty') as typeof import('node-pty');
      const term = pty.spawn(SHELL, ['-c', command], { cwd, env, name: 'dumb', encoding: null });
      this.pid = term.pid;
      this.#terminal = term;
      const text = plainText();
      term.onData(data => append(text.write(Buffer.from(data))));
      term.onExit(({ exitCode, signal }) => {
        this.#terminal = undefined;
        append(text.end());
        const name = Object.entries(constants.signals).find(([, value]) => value === signal)?.[0];
        void finish(signal ? null : exitCode, signal ? name ?? String(signal) : null);
      });
    } else {
      const child = spawn(SHELL, ['-c', command], { cwd, detached: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
      this.pid = child.pid;
      const streams = [[child.stdout, plainText()], [child.stderr, plainText()]] as const;
      for (const [stream, text] of streams) stream.on('data', (chunk: Buffer) => append(text.write(chunk)));
      child.once('exit', () => { void this.#release(); });
      child.once('error', error => append(error.message + '\n'));
      child.once('close', (code, signal) => {
        for (const [, text] of streams) append(text.end());
        void finish(code, signal);
      });
    }
    this.#release = this.pid ? ownGroup(this.pid, origin.tty) : async () => {};
    const timer = origin.timeout ? setTimeout(() => { void this.kill().catch(() => {}); }, origin.timeout * 1000) : undefined;
  }

  write(chars: string) {
    if (!this.origin.tty) throw new Error('Start a terminal with tty: true before writing input.');
    if (!chars) return;
    if (!this.#terminal || this.#killing) throw new Error('Terminal has ended.');
    this.#terminal.write(chars);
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
    this.#killing ??= (async () => {
      await this.#release();
      if (!(await within(this.ended, 2000))) {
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
