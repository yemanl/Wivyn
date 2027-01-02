import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ToolExecutionApi } from '@earendil-works/pi-durable';
import { PROCESS_LIMITS, PROCESS_TOOLS, processes as contract, serve, ModuleError } from '@wivyn/protocol';
import { defineTool, defineModule, section, Type, type ModuleTool } from '../../runtime/module.js';
import { ownGroup } from '../../runtime/shell.js';
import { endLeftovers, remember, type Leader } from './leftovers.js';
import { processTable, within, type BackgroundProcess } from './table.js';

/** How long `process_start` watches a new process, so a command that fails at once says so in its result. */
const GLANCE_MS = 1000;
const YieldTime = Type.Optional(Type.Integer({ minimum: 0, maximum: 120_000, description: 'Milliseconds to wait for exit before returning new output.' }));
/** How often the window hears that a process wrote more, at most. */
const OUTPUT_EVERY_MS = 250;

export type RunningProcessSummary = {
  readonly id: string;
  readonly command: string;
  readonly cwd: string;
};

export type ProcessesApi = {
  ownShellGroup(pid: number): () => Promise<void>;
  killTerminals(owner: string): Promise<void>;
  /** Stops running background processes spawned by `childConversationId`, leaving parent processes running. */
  killForChild(childConversationId: string): Promise<void>;
  /** Whether `rootConversationId` currently has any live background processes running. */
  hasRunning(rootConversationId: string): boolean;
  /** Lists running background processes scoped to `conversationId` (child conversations see only their own). */
  listRunning(conversationId: string, options?: { isChild?: boolean }): readonly RunningProcessSummary[];
};

declare module '../../runtime/module.js' {
  interface ModuleApis { processes: ProcessesApi }
}

const GUIDE = [
  'Use process_start for a command that keeps running or that you want to check on later: a dev server, a watcher, a long build or test run. Use bash for a command that finishes on its own.',
  'process_start returns the process id after yield_time_ms (default 1000) or exit. process_output gives what the process wrote since you last read it, and can wait for it to exit; process_kill stops it. Everything a process starts ends with it.',
  'For interactive work use process_start with tty:true and command "bash --noprofile --norc -i". Use write_stdin with its id and chars ending in newline, empty to poll, or U+0003 for Ctrl+C. The shell keeps cwd and environment. Never type secrets.',
  'The owner can inspect and stop running background processes beside the composer. Kill one when it is no longer needed; all of them end when Wivyn closes.',
].join('\n');

const IdParameter = Type.String({ pattern: '^p-[0-9a-f]{8}$', description: 'The id process_start returned.' });

function standing(job: BackgroundProcess) {
  const { status, exitCode, signal } = job.describe();
  if (status === 'running') return 'is running';
  if (status === 'killed') return 'was killed';
  return exitCode === null ? `ended by ${signal ?? 'a signal'}` : `exited with code ${exitCode}`;
}

/** What Wivyn reads: the head and tail since it last read, then how the process stands. */
function result(job: BackgroundProcess) {
  const text = job.model.drain();
  const lines = [
    ...(text ? [text.replace(/\n$/, '')] : ['(no new output)']),
    '',
    `[${job.id} ${standing(job)}: ${job.command.split('\n')[0]}]`,
  ];
  return { output: [{ type: 'text' as const, text: lines.join('\n') }], details: job.describe() };
}

/**
 * Processes: commands that run in the background while the turn goes on, such as a dev server, at the conversation's
 * folder on this computer. Each belongs to the owner's conversation (a subagent's to its parent's), keeps its latest
 * output, and ends with everything it started when it is killed or when the core closes. A start after the core died
 * without closing ends what it left running.
 */
export default defineModule(ctx => {
  const conversations = () => ctx.use('conversations');
  const leaders = () => join(ctx.directory, 'running.json');
  const timers = new Map<BackgroundProcess, NodeJS.Timeout>();
  let closing = false;
  let saving = Promise.resolve();

  const foreground = new Map<number, Leader>();
  function save() {
    if (closing) return;
    const running = table.running().flatMap(job => job.pid ? [{ pid: job.pid, startedAt: job.startedAt.getTime(), tty: job.origin.tty }] : []);
    const snapshot = [...running, ...foreground.values()];
    saving = saving.then(() => remember(leaders(), snapshot)).catch(() => {});
  }
  const table = processTable({
    changed(owner) {
      if (closing) return;
      ctx.emit('changed', { conversationId: owner });
      save();
    },
    output(job) {
      if (closing || timers.has(job)) return;
      timers.set(job, setTimeout(() => {
        timers.delete(job);
        ctx.emit('output', { conversationId: job.owner, id: job.id });
      }, OUTPUT_EVERY_MS));
    },
  });

  async function find(call: Pick<ToolExecutionApi, 'conversationId'>, id: string) {
    const turn = await conversations().activeTurnOf(call.conversationId);
    if (!turn) throw new Error('This conversation is not registered.');
    const job = table.find(turn.rootConversationId, id);
    if (job && job.origin.childConversationId !== turn.childConversationId) {
      throw new Error('This process belongs to another agent.');
    }
    if (!job) throw new Error(`No process ${id} in this conversation. Processes end when Wivyn closes, so one from before is gone.`);
    return job;
  }

  /** A process of a conversation the window names. */
  async function owned(conversationId: string, id: string) {
    await conversations().resolve(conversationId);
    const job = table.find(conversationId, id);
    if (!job) throw new ModuleError('unknown_process');
    return job;
  }

  async function yieldOutput(job: BackgroundProcess, ms: number, signal?: AbortSignal) {
    try {
      signal?.throwIfAborted();
      if (ms && job.running) await within(job.ended, ms, signal);
      return result(job);
    } catch (error) {
      await job.kill();
      throw error;
    }
  }

  const input: ModuleTool = {
    ...defineTool({
      name: 'write_stdin',
      description: 'Send input to a running tty process, or poll with empty chars. Use U+0003 for Ctrl+C.',
      parameters: Type.Object({
        id: IdParameter, chars: Type.String({ maxLength: 65_536 }), yield_time_ms: YieldTime,
      }),
      async execute({ id, chars, yield_time_ms = 250 }, call, context) {
        const job = await find(call, id);
        context.abortSignal?.throwIfAborted();
        const finish = chars && ctx.has('task')
          ? ctx.use('task').beginSharedShellObservation(call.conversationId, 'write_stdin')
          : undefined;
        try {
          job.write(chars);
          return await yieldOutput(job, yield_time_ms, context.abortSignal);
        } finally {
          await finish?.();
        }
      },
    }),
    effect: 'unknown',
    content: 'terminal',
  };

  const start: ModuleTool = {
    ...defineTool({
      name: PROCESS_TOOLS.start,
      description: 'Start a shell command and return its id and output after yield_time_ms (default 1000) or exit. '
        + 'For dev servers, watchers and long runs; it keeps running across turns until it exits or you kill it.',
      parameters: Type.Object({
        tty: Type.Optional(Type.Boolean({ description: 'Allocate an interactive terminal for write_stdin.' })),
        yield_time_ms: YieldTime,
        timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 86400, description: 'Lifetime in seconds, independent of yield.' })),
        command: Type.String({ minLength: 1, maxLength: PROCESS_LIMITS.command, description: 'The shell command, run with bash.' }),
        cwd: Type.Optional(Type.String({ description: 'The folder to run in, relative to the conversation folder. Defaults to the conversation folder.' })),
      }),
      async execute({ command, cwd, tty = false, yield_time_ms = GLANCE_MS, timeout }, call, context) {
        const turn = await conversations().activeTurnOf(call.conversationId);
        if (!turn) throw new Error('This conversation is not registered.');
        const baseCwd = call.env?.cwd ?? homedir();
        const folder = resolve(baseCwd, cwd ?? '.');
        if (!(await stat(folder).then(found => found.isDirectory(), () => false))) throw new Error(`No folder at ${folder}.`);
        context.abortSignal?.throwIfAborted();
        const finish = ctx.has('task')
          ? ctx.use('task').beginSharedShellObservation(call.conversationId, PROCESS_TOOLS.start)
          : undefined;
        const job = table.start(turn.rootConversationId, command, folder, {
          tty, timeout,
          childConversationId: turn.childConversationId,
          rootRequestId: turn.rootRequestId,
          taskCallId: call.callId,
        });
        if (finish) void job.ended.then(finish).catch(() => {}); // Missing end keeps evidence conservative.
        return yieldOutput(job, yield_time_ms, context.abortSignal);
      },
    }),
    effect: 'unknown',
    content: 'terminal',
  };

  const output: ModuleTool = {
    ...defineTool({
      name: PROCESS_TOOLS.output,
      description: 'Read what a background process wrote since you last read it, and whether it is still running. '
        + 'With `wait`, first wait up to that many seconds for it to exit, as for a test run; it returns as soon as the process exits.',
      parameters: Type.Object({
        id: IdParameter,
        wait: Type.Optional(Type.Integer({ minimum: 0, maximum: PROCESS_LIMITS.wait, description: 'Seconds to wait for the process to exit first. Default 0.' })),
      }),
      replay: 'safe',
      async execute({ id, wait = 0 }, call, context) {
        const job = await find(call, id);
        if (wait > 0 && job.running) await within(job.ended, wait * 1000, context.abortSignal);
        return result(job);
      },
    }),
    effect: 'none',
    content: 'terminal',
  };

  const kill: ModuleTool = {
    ...defineTool({
      name: PROCESS_TOOLS.kill,
      description: 'Stop a background process and everything it started, and read what it wrote since you last read it.',
      parameters: Type.Object({ id: IdParameter }),
      replay: 'safe',
      async execute({ id }, call) {
        const job = await find(call, id);
        await job.kill();
        return result(job);
      },
    }),
    effect: 'none',
    content: 'terminal',
  };

  return {
    name: 'processes',
    description: 'process_start, write_stdin, process_output and process_kill: commands that run in the background, controlled beside the composer.',
    api: {
      ownShellGroup(pid) {
        foreground.set(pid, { pid, startedAt: ctx.now() });
        save();
        const release = ownGroup(pid);
        let pending: Promise<void> | undefined;
        return () => pending ??= release().finally(() => { foreground.delete(pid); save(); });
      },
      async killTerminals(owner) {
        await Promise.all(table.list(owner).filter(job => job.origin.tty).map(job => job.kill()));
      },
      killForChild: childConversationId => table.killForChild(childConversationId),
      hasRunning: rootConversationId => table.hasRunning(rootConversationId),
      listRunning: (conversationId, options) => {
        if (options?.isChild) {
          return table
            .running()
            .filter(job => job.origin.childConversationId === conversationId)
            .map(job => ({ id: job.id, command: job.command, cwd: job.cwd }));
        }
        return table
          .list(conversationId)
          .filter(job => job.running)
          .map(job => ({ id: job.id, command: job.command, cwd: job.cwd }));
      },
    } satisfies ProcessesApi,
    sections: [
      section('processes', input =>
        input.agent.tools.some(tool => tool.name === PROCESS_TOOLS.start) ? GUIDE : undefined,
      ),
    ],
    tools: [start, input, output, kill],
    methods: serve(contract, {
      async list({ conversationId }) {
        await conversations().resolve(conversationId);
        return { processes: table.list(conversationId).map(job => job.describe()) };
      },
      async output({ conversationId, id, after }) {
        return { id, ...(await owned(conversationId, id)).output.read(after, PROCESS_LIMITS.read) };
      },
      async kill({ conversationId, id }) {
        const job = await owned(conversationId, id);
        await job.kill();
        return job.describe();
      },
    }),
    async start() {
      await endLeftovers(leaders(), ctx.now);
      if (ctx.channel === 'stable') {
        await endLeftovers(join(ctx.home, 'modules', 'processes', 'running.json'), ctx.now);
      }
    },
    async stop() {
      closing = true;
      for (const timer of timers.values()) clearTimeout(timer);
      await table.close();
      await saving;
      // Ends anything a kill could not, and forgets the saved groups.
      await endLeftovers(leaders(), ctx.now);
    },
  };
});
