import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRunNowCustody, readRunNowRequests } from '../run-now-requests.js';
import type { Occurrence, RunNowComparison, RunNowInput } from '@wivyn/contracts';

/**
 * Default-discovered diagnostic for the Electron cleanup-failure journeys: it exercises
 * the exact fault-helper ordering (preserve bytes, replace the live journal with a
 * directory, keep the real persistence failure) and the evidence-read ordering the
 * journeys depend on, without needing a display or Electron.
 */
const input = (): RunNowInput => ({ conversationId: randomUUID(), routineId: randomUUID(), requestId: randomUUID(), expectedRevision: 2 });
const acknowledgement = (i: RunNowInput): Occurrence => ({ occurrenceId: randomUUID(), routineId: i.routineId, revision: i.expectedRevision, kind: 'run_now', scheduledAt: '2026-10-21T00:00:05.000Z', taskId: null, status: 'reserved', reason: 'none' });

async function arrange() {
  const directory = await mkdtemp(join(tmpdir(), 'run-now-fault-'));
  const path = join(directory, 'desktop-run-now-requests.json');
  const i = input(), ack = acknowledgement(i);
  const ports = { compare: async (value: RunNowInput): Promise<RunNowComparison> => ({ input: value, disposition: 'accepted', acknowledgement: ack }), forward: async () => ack };
  const custody = await createRunNowCustody(path, ports);
  await custody.capture(i);
  const before = await readFile(path, 'utf8');
  return { directory, path, i, ack, ports, custody, before };
}

test('the cleanup fault preserves the genuine entry, then the live journal read fails with EISDIR', async () => {
  const f = await arrange();
  try {
    // Fault helper ordering: read the real bytes first, then obstruct the live path.
    const preserved = await readFile(f.path, 'utf8');
    await rename(f.path, f.path + '.original');
    await mkdir(f.path);
    assert.equal(preserved, f.before, 'the preserved copy is the pre-obstruction journal');
    // The production persistence step now fails for a real filesystem reason.
    await assert.rejects(f.custody.acknowledge({ input: f.i, disposition: 'accepted', acknowledgement: f.ack }), /run_now_uncertain/u);
    // Evidence reads must use the preserved copy: the live path is a directory.
    await assert.rejects(readFile(f.path, 'utf8'), (error: NodeJS.ErrnoException) => error.code === 'EISDIR');
    const evidence = await readFile(f.path + '.original', 'utf8');
    assert.equal(evidence, f.before, 'the retained entry survives verbatim');
    assert.equal((await readRunNowRequests(f.path + '.original')).length, 1);
    // Main's latch is closed for every subsequent read and action.
    for (const call of [() => f.custody.summaries(), () => f.custody.read(f.i), () => f.custody.reconcile(f.i), () => f.custody.release(f.i)]) {
      await assert.rejects(call(), /run_now_uncertain/u);
    }
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});

test('restoring only the test obstruction makes the live journal byte-identical again', async () => {
  const f = await arrange();
  try {
    await rename(f.path, f.path + '.original');
    await mkdir(f.path);
    await assert.rejects(f.custody.acknowledge({ input: f.i, disposition: 'accepted', acknowledgement: f.ack }), /run_now_uncertain/u);
    await rm(f.path, { recursive: true, force: true });
    await rename(f.path + '.original', f.path);
    // Restored bytes equal the pre-obstruction snapshot, and a fresh custody instance
    // re-reads the exact tuple (a new Main process after relaunch).
    assert.equal(await readFile(f.path, 'utf8'), f.before);
    const reopened = await createRunNowCustody(f.path, f.ports);
    assert.deepEqual(await reopened.summaries(), [{ input: f.i, capturedAt: JSON.parse(f.before).entries[0].capturedAt }]);
  } finally { await rm(f.directory, { recursive: true, force: true }); }
});
