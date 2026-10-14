import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { SubmissionSchema, PendingJournalSchema } from '@wivyn/contracts';
import type { Submission } from '@wivyn/contracts';

export async function readPending(path: string): Promise<Submission[]> {
  let data: Buffer;
  try { data = await readFile(path); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  if (data.byteLength > 1_048_576) throw new Error('Invalid pending journal');
  const value: unknown = JSON.parse(data.toString());
  const legacy = SubmissionSchema.safeParse(value);
  return legacy.success ? [legacy.data] : PendingJournalSchema.parse(value).submissions;
}
export async function writePending(path: string, submissions: Submission[]) {
  const journal = PendingJournalSchema.parse({ schemaVersion: 2, submissions });
  await writeFile(path + '.tmp', JSON.stringify(journal), { mode: 0o600 });
  await chmod(path + '.tmp', 0o600);
  await rename(path + '.tmp', path);
}
