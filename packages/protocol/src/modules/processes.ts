import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
/** The tools Wivyn runs background processes with. */
export const PROCESS_TOOLS = { start: 'process_start', output: 'process_output', kill: 'process_kill' } as const;
/**
 * `running`: processes a conversation may have running at once. `kept`: finished ones it keeps to read. `buffer`: the
 * characters of output a process keeps, its latest. `read`: the characters one read returns at most. `wait`: the
 * seconds `process_output` may wait for a process to exit.
 */
export const PROCESS_LIMITS = { running: 8, kept: 20, buffer: 256_000, read: 64_000, command: 4000, wait: 120 } as const;

export const ProcessIdSchema = z.string().regex(/^p-[0-9a-f]{8}$/);

/**
 * A background process: its command and the folder it runs in, and how it stands. `running` until its command ends:
 * `exited` on its own, with its exit code or the signal that ended it, or `killed` by Wivyn, the owner or the core
 * closing. Times are ISO.
 */
export const ProcessSchema = z.strictObject({
  id: ProcessIdSchema,
  command: z.string().min(1).max(PROCESS_LIMITS.command),
  cwd: z.string(),
  status: z.enum(['running', 'exited', 'killed']),
  exitCode: z.number().int().nullable(),
  signal: z.string().nullable(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
});
export type Process = z.infer<typeof ProcessSchema>;

/**
 * Output after a position: the last `PROCESS_LIMITS.read` characters of it, `skipped` the characters between the
 * position and `text` (dropped from the buffer or past what one read returns), and `next` the position to read from
 * next. Positions count characters since the process started.
 */
export const ProcessOutputSchema = z.strictObject({
  id: ProcessIdSchema,
  text: z.string().max(PROCESS_LIMITS.read),
  skipped: z.number().int().nonnegative(),
  next: z.number().int().nonnegative(),
});
export type ProcessOutput = z.infer<typeof ProcessOutputSchema>;

const ProcessRefSchema = z.strictObject({ conversationId: ConversationIdSchema, id: ProcessIdSchema });

/**
 * Processes: the background processes Wivyn started in a conversation, a subagent's included, newest first. `output`
 * reads one's output after `after`, or its latest without it; `kill` ends one with everything it started. `changed`
 * says a process started or ended; `output` says one wrote more, at most a few times a second. Errors:
 * `unknown_conversation`, `unknown_process`.
 */
export const processes = defineContract({
  name: 'processes',
  methods: {
    list: { input: z.strictObject({ conversationId: ConversationIdSchema }), output: z.strictObject({ processes: z.array(ProcessSchema) }) },
    output: { input: ProcessRefSchema.extend({ after: z.number().int().nonnegative().optional() }), output: ProcessOutputSchema },
    kill: { input: ProcessRefSchema, output: ProcessSchema },
  },
  events: {
    changed: z.strictObject({ conversationId: ConversationIdSchema }),
    output: ProcessRefSchema,
  },
});
