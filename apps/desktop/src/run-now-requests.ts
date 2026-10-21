import { isDeepStrictEqual } from 'node:util';
import { constants } from 'node:fs';
import { open, chmod, writeFile, rename } from 'node:fs/promises';
import { RunNowJournalSchema, RunNowInputSchema, RunNowComparisonSchema, MAX_RUN_NOW_FILE_BYTES, sameRunNowInput } from '@wivyn/contracts';
import type { RunNowInput, RunNowEntry, RunNowComparison, Occurrence } from '@wivyn/contracts';
export class RunNowPreflightError extends Error { constructor() { super('run_now_full'); } }
export async function readRunNowRequests(path: string): Promise<RunNowEntry[]> {
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_RUN_NOW_FILE_BYTES) throw new Error();
    const data = Buffer.alloc(MAX_RUN_NOW_FILE_BYTES + 1); let length = 0;
    while (length < data.length) { const r = await file.read(data, length, data.length - length, length); if (!r.bytesRead) break; length += r.bytesRead; }
    if (length > MAX_RUN_NOW_FILE_BYTES) throw new Error();
    return RunNowJournalSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, length)))).entries;
  } finally { await file.close(); }
}
export async function writeRunNowRequests(path: string, entries: RunNowEntry[]) {
  const journal = RunNowJournalSchema.parse({ schemaVersion: 1, entries });
  await writeFile(path + '.tmp', JSON.stringify(journal), { mode: 0o600 });
  await chmod(path + '.tmp', 0o600); await rename(path + '.tmp', path);
}
export async function createRunNowCustody(path: string, ports: {
  compare(input: RunNowInput): Promise<RunNowComparison>;
  forward(input: RunNowInput): Promise<Occurrence>;
}) {
  let entries: RunNowEntry[] = [], broken: string | null = null, sealed = false;
  try { entries = await readRunNowRequests(path); } catch { broken = 'run_now_unavailable'; }
  let mutations: Promise<unknown> = Promise.resolve(); const routines = new Map<string, Promise<unknown>>();
  const check = () => { if (broken) throw new Error(broken); };
  const exact = (input: RunNowInput) => { check(); const entry = entries.find(e => e.input.routineId === input.routineId); if (!entry || !sameRunNowInput(input, entry.input)) throw new Error('run_now_conflict'); return entry; };
  function mutate<T>(fn: () => Promise<T>) { const result = mutations.then(() => { check(); return fn(); }); mutations = result.catch(() => {}); return result; }
  function order<T>(raw: RunNowInput, fn: (input: RunNowInput) => Promise<T>) {
    const input = RunNowInputSchema.parse(raw);
    if (sealed) return Promise.reject(new Error('runtime_unavailable'));
    const result = (routines.get(input.routineId) ?? Promise.resolve()).then(() => { check(); return fn(input); });
    const tail = result.catch(() => {}); routines.set(input.routineId, tail);
    void tail.then(() => { if (routines.get(input.routineId) === tail) routines.delete(input.routineId); }); return result;
  }
  async function persist(next: RunNowEntry[]) {
    if (!RunNowJournalSchema.safeParse({ schemaVersion: 1, entries: next }).success) throw new RunNowPreflightError();
    try { await writeRunNowRequests(path, next); entries = next; }
    catch { broken = 'run_now_uncertain'; throw new Error(broken); }
  }
  async function compare(input: RunNowInput) {
    const saved = exact(input); const proof = RunNowComparisonSchema.parse(await ports.compare(saved.input));
    check(); exact(saved.input);
    if (!sameRunNowInput(input, proof.input)) throw new Error('run_now_unavailable'); return proof;
  }
  async function forward(input: RunNowInput) { if (sealed) throw new Error('runtime_unavailable'); return ports.forward(exact(input).input); }
  async function remove(input: RunNowInput) { await mutate(async () => { const saved = exact(input); await persist(entries.filter(e => e !== saved)); }); }
  async function captureOrdered(input: RunNowInput) {
      check();
      const retained = entries.find(e => e.input.routineId === input.routineId);
      if (retained && !sameRunNowInput(retained.input, input)) throw new Error('run_now_conflict');
      if (entries.some(e => e.input.requestId === input.requestId && e.input.routineId !== input.routineId)) throw new Error('run_now_conflict');
      // Authoritative source binding is required before any file mutation/forward.
      const authority = RunNowComparisonSchema.parse(await ports.compare(input));
      if (!sameRunNowInput(authority.input, input)) throw new Error('run_now_unavailable');
      await mutate(async () => {
        if (entries.some(e => e.input.routineId === input.routineId)) { exact(input); return true; }
        if (entries.some(e => e.input.requestId === input.requestId)) throw new Error('run_now_conflict');
        await persist([...entries, { input, capturedAt: new Date().toISOString() }]);
      });
      // A repeated exact request is the same explicit original operation. If Engine
      // already committed it, return that immutable acknowledgement; a verified
      // absence permits the legacy retry to forward the saved control unchanged.
      if (authority.disposition === 'accepted') return authority.acknowledgement;
      return forward(input);
  }

  return {
    seal() { sealed = true; },
    async drain() { await Promise.allSettled([...routines.values()]); await mutations; },
    async summaries() { await mutations; check(); return structuredClone(entries); },
    async read(raw: RunNowInput) { const input = RunNowInputSchema.parse(raw); await mutations; return structuredClone(exact(input)); },
    /** Legacy v7 entry: resolve the immutable source inside per-routine ordering. */
    legacyCapture(raw: RunNowInput, resolveSource: () => Promise<string>) {
      return order(raw, async input => {
        const conversationId = await resolveSource();
        const resolved = { ...input, conversationId };
        const acknowledgement = await captureOrdered(resolved);
        return { input: resolved, acknowledgement };
      });
    },
    capture(raw: RunNowInput) { return order(raw, captureOrdered); },
    reconcile(raw: RunNowInput) { return order(raw, compare); },
    retry(raw: RunNowInput) { return order(raw, async input => {
      const proof = await compare(input); if (proof.disposition === 'accepted') return proof;
      let acknowledgement: Awaited<ReturnType<typeof ports.forward>>;
      try { acknowledgement = await forward(input); } catch (error) {
        // A lost reply may hide a committed reservation. Authoritative comparison decides; do not report success from the transport alone.
        const converged = await compare(input); if (converged.disposition === 'accepted') return converged; throw error;
      }
      return RunNowComparisonSchema.parse({ input, disposition: 'accepted', acknowledgement });
    }); },
    acknowledge(proof: RunNowComparison) {
      const parsed = RunNowComparisonSchema.parse(proof);
      return order(parsed.input, async input => {
        if (parsed.disposition !== 'accepted') throw new Error('run_now_conflict');
        const fresh = await compare(input);
        if (fresh.disposition !== 'accepted' || !isDeepStrictEqual(fresh, parsed)) throw new Error('run_now_conflict');
        await remove(input);
      });
    },
    release(raw: RunNowInput) { return order(raw, async input => {
      if ((await compare(input)).disposition !== 'absent') throw new Error('run_now_conflict'); await remove(input);
    }); },
    /**
     * Receiver-side retirement of a legacy v7 reply. It is a conditional cleanup, not
     * a bypass: the exact retained tuple must still be proven accepted by a fresh
     * ordered comparison, and the supplied occurrence acknowledgement must match.
     */
    legacyAck(raw: RunNowInput & { occurrenceId: string }) {
      const retained = entries.find(e => sameRunNowInput(e.input, raw));
      if (!retained) throw new Error('run_now_conflict');
      return order(retained.input, async input => {
        const proof = await compare(input);
        if (proof.disposition !== 'accepted' || proof.acknowledgement.occurrenceId !== raw.occurrenceId) throw new Error('run_now_conflict');
        await remove(input);
      });
    },
  };
}
