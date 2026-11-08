import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { DaySchema, VesperRunSchema } from '@wivyn/accord';
import { z } from '@wivyn/vine';

/**
 * A review whose files are not all written yet: for each file, its path in the home, the SHA-256 of the text the
 * review read and the whole new text; the Skills to draft; and the log lines. Kept so a restart finishes it without
 * asking the model again.
 */
const PendingSchema = z.strictObject({
  day: DaySchema,
  at: z.iso.datetime(),
  files: z.array(z.strictObject({ path: z.string().max(4096), before: z.string().regex(/^[0-9a-f]{64}$/), text: z.string() })).max(16),
  skills: z.array(z.strictObject({ name: z.string().max(64), description: z.string().max(1_024), instructions: z.string().max(8_000) })).max(4).default([]),
  log: z.array(z.string().max(1_000)).max(80),
});
/**
 * The last day reviewed, the last review, a review not yet written, and the Skills Vesper drafted: `deleted` once the
 * owner removed one, so it is never drafted again.
 */
const StateSchema = z.strictObject({
  lastDay: DaySchema.optional(),
  last: VesperRunSchema.optional(),
  pending: PendingSchema.optional(),
  skills: z.record(z.string().max(64), z.enum(['drafted', 'deleted'])).optional(),
});
export type Pending = z.infer<typeof PendingSchema>;
export type VesperState = z.infer<typeof StateSchema>;

/** Vesper's state in its directory; a missing or unreadable file is a Vesper that has never run. */
export async function readState(file: string): Promise<VesperState> {
  try {
    const parsed = StateSchema.safeParse(JSON.parse(await readFile(file, 'utf8')));
    return parsed.success ? parsed.data : {};
  } catch { return {}; }
}

/** Replace the state whole and atomically, readable by the owner only. */
export async function writeState(file: string, state: VesperState): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(StateSchema.parse(state), null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}
