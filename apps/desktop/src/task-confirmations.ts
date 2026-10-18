import { chmod, open, rename, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { TaskConfirmationJournalSchema, ReviewedTaskAdmissionSchema, fitsTaskConfirmation, MAX_TASK_CONFIRMATION_FILE_BYTES } from '@wivyn/contracts';
import type { ReviewedTaskAdmission, TaskAdmissionComparison, TaskSummary } from '@wivyn/contracts';

export class TaskConfirmationPreflightError extends Error { constructor() { super('confirmation_full'); } }

export async function readTaskConfirmations(path: string): Promise<ReviewedTaskAdmission[]> {
  let file;
  try { file = await open(path, 'r'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_TASK_CONFIRMATION_FILE_BYTES) throw new Error();
    const data = Buffer.alloc(MAX_TASK_CONFIRMATION_FILE_BYTES + 1);
    let length = 0;
    while (length < data.length) { const r = await file.read(data, length, data.length - length, length); if (!r.bytesRead) break; length += r.bytesRead; }
    if (length > MAX_TASK_CONFIRMATION_FILE_BYTES) throw new Error();
    return TaskConfirmationJournalSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length)))).entries;
  } finally { await file.close(); }
}
export async function writeTaskConfirmations(path: string, entries: ReviewedTaskAdmission[]) {
  const journal = TaskConfirmationJournalSchema.parse({ schemaVersion: 1, entries });
  await writeFile(path + '.tmp', JSON.stringify(journal), { mode: 0o600 });
  await chmod(path + '.tmp', 0o600); await rename(path + '.tmp', path);
}
export async function createTaskCustody(path: string, ports: {
  compare(input: ReviewedTaskAdmission): Promise<TaskAdmissionComparison>;
  forward(input: ReviewedTaskAdmission): Promise<TaskSummary>;
}) {
  let entries: ReviewedTaskAdmission[] = []; let broken: 'confirmation_unavailable' | 'confirmation_uncertain' | null = null;
  try { entries = await readTaskConfirmations(path); } catch { broken = 'confirmation_unavailable'; }
  let sealed = false; let mutations: Promise<unknown> = Promise.resolve();
  const origins = new Map<string, Promise<unknown>>();
  const check = () => { if (broken) throw new Error(broken); };
  function mutate<T>(op: () => Promise<T>): Promise<T> {
    const result = mutations.then(() => { check(); return op(); }); mutations = result.catch(() => {}); return result;
  }
  function order<T>(origin: string, op: () => Promise<T>): Promise<T> {
    if (sealed) return Promise.reject(new Error('runtime_unavailable'));
    const result = (origins.get(origin) ?? Promise.resolve()).then(() => { check(); return op(); });
    const settled = result.catch(() => {}); origins.set(origin, settled);
    void settled.then(() => { if (origins.get(origin) === settled) origins.delete(origin); }); return result;
  }
  async function persist(next: ReviewedTaskAdmission[]) {
    // Size/schema preflight is definite, before any filesystem mutation.
    if (!TaskConfirmationJournalSchema.safeParse({ schemaVersion: 1, entries: next }).success) throw new TaskConfirmationPreflightError();
    try { await writeTaskConfirmations(path, next); entries = next; }
    catch { broken = 'confirmation_uncertain'; throw new Error(broken); }
  }
  function parsed(raw: ReviewedTaskAdmission) {
    const input = ReviewedTaskAdmissionSchema.parse(raw);
    if (!fitsTaskConfirmation(input)) throw new TaskConfirmationPreflightError(); return input;
  }
  function exact(input: ReviewedTaskAdmission) {
    check(); const saved = entries.find(e => e.conversationId === input.conversationId);
    if (!saved || !isDeepStrictEqual(saved, input)) throw new Error('confirmation_conflict'); return saved;
  }
  async function compare(input: ReviewedTaskAdmission) {
    const saved = exact(input); const proof = await ports.compare(saved); check(); exact(saved);
    if (!isDeepStrictEqual(proof.input, saved) || !['matched', 'absent'].includes(proof.disposition)) throw new Error('confirmation_unavailable');
    return proof;
  }
  async function forward(input: ReviewedTaskAdmission) {
    if (sealed) throw new Error('runtime_unavailable');
    return ports.forward(exact(input));
  }
  return {
    seal() { sealed = true; },
    async drain() { await Promise.allSettled([...origins.values()]); await mutations; },
    async summaries() { await mutations; check(); return entries.map(({ conversationId, taskId, requestId }) => ({ conversationId, taskId, requestId })); },
    async read(binding: { conversationId: string; taskId: string; requestId: string }) {
      await mutations; check(); const e = entries.find(e => e.conversationId === binding.conversationId && e.taskId === binding.taskId && e.requestId === binding.requestId);
      if (!e) throw new Error('confirmation_conflict'); return structuredClone(e);
    },
    confirm(raw: ReviewedTaskAdmission) {
      const input = parsed(raw);
      return order(input.conversationId, async () => {
        const wasSaved = await mutate(async () => {
          const prior = entries.find(e => e.conversationId === input.conversationId);
          if (prior) { exact(input); return true; }
          if (entries.some(e => e.taskId === input.taskId || e.requestId === input.requestId)) throw new Error('confirmation_conflict');
          await persist([...entries, input]); return false;
        });
        if (wasSaved && (await compare(input)).disposition !== 'absent') throw new Error('confirmation_conflict');
        return forward(input);
      });
    },
    reconcile(raw: ReviewedTaskAdmission) { const input = parsed(raw); return order(input.conversationId, () => compare(input)); },
    retry(raw: ReviewedTaskAdmission) { const input = parsed(raw); return order(input.conversationId, async () => {
      if ((await compare(input)).disposition !== 'absent') throw new Error('confirmation_conflict');
      await forward(input);
    }); },
    acknowledge(proof: TaskAdmissionComparison) {
      const input = parsed(proof.input); return order(input.conversationId, async () => {
        if (proof.disposition !== 'matched' || (await compare(input)).disposition !== 'matched') throw new Error('confirmation_conflict');
        await mutate(async () => { const saved = exact(input); await persist(entries.filter(e => e !== saved)); });
      });
    },
    release(raw: ReviewedTaskAdmission) {
      const input = parsed(raw); return order(input.conversationId, async () => {
        if ((await compare(input)).disposition !== 'absent') throw new Error('confirmation_conflict');
        await mutate(async () => { const saved = exact(input); await persist(entries.filter(e => e !== saved)); });
      });
    },
  };
}
