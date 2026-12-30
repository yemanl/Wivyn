import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { EntryId, EntryRecord } from '@earendil-works/pi-durable';
import { WaitAgentDetailsSchema, WaitAgentResultSchema } from '@wivyn/protocol';
import { applyProjectEdit } from '../../runtime/file-observe.js';
import type { EntryClassification } from '../conversations/registry.js';
import { renderWorkingStateReminder } from '../context/working-state.js';
import { sanitizeEntriesForPortableFork } from './fork-history.js';
import { buildFinalAnswerPayload, renderInterAgentPlainText } from './helpers.js';
import { resolveWaitTimeoutMs } from './wait.js';

test('H14: fork_context honors effective contributions, strips internal inputs/aborted partials/compaction file-ops/split reminders', () => {
  const entries: EntryRecord[] = [
    {
      id: 1 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'ORIGINAL_OMITTED_SECRET', timestamp: 1 }],
    },
    {
      id: 2 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'ORIGINAL_BEFORE_REPLACE', timestamp: 2 }],
    },
    {
      id: 3 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'ABORTED_PARTIAL_SHOULD_NOT_LEAK' }],
          stopReason: 'aborted',
          timestamp: 3,
        } as never,
      ],
    },
    {
      id: 4 as EntryId,
      conversationId: 1 as never,
      kind: 'wivyn.task-report',
      model: [{ role: 'user', content: '[Subagent finished] INTERNAL_REPORT_SECRET', timestamp: 4 }],
    },
    {
      id: 5 as EntryId,
      conversationId: 1 as never,
      kind: 'wivyn.routine-trigger',
      model: [{ role: 'user', content: 'ROUTINE_TRIGGER_SECRET', timestamp: 5 }],
    },
    {
      id: 6 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.compaction',
      model: [
        {
          role: 'user',
          content:
            'Compacted summary.\n\n<wivyn-file-ops>\nread: secret.env\n</wivyn-file-ops>\n<wivyn-internal>DROP_ME</wivyn-internal>',
          timestamp: 6,
        },
      ],
    },
    {
      id: 7 as EntryId,
      conversationId: 1 as never,
      kind: 'pi.user',
      model: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Owner question <wivyn-working-state>\nsplit start' },
            { type: 'text', text: 'split end</wivyn-working-state> visible tail' },
          ],
          timestamp: 7,
        },
      ],
    },
  ];

  // Effective contributions: entry 1 omitted ([]), entry 2 replaced.
  const contributions = [
    [],
    [{ role: 'user' as const, content: 'REPLACED_SAFE_TEXT', timestamp: 2 }],
    entries[2]!.model!,
    entries[3]!.model!,
    entries[4]!.model!,
    entries[5]!.model!,
    entries[6]!.model!,
  ];

  const classification: EntryClassification = {
    inputKindByEntry: new Map([
      [2 as EntryId, 'owner'],
      [4 as EntryId, 'backgroundTask'],
      [5 as EntryId, 'routine'],
      [7 as EntryId, 'owner'],
    ]),
    wireProvenanceByEntry: new Map(),
    internalFeedbackEntryIds: new Set(),
    candidateAnswerEntryIds: new Set(),
    supersededAnswerEntryIds: new Set(),
    finalAnswerEntryIds: new Set(),
    feedbackRecords: [],
    abortedReviewAnswerEntryIds: new Set(),
    failedReviewAnswerEntryIds: new Set(),
  };

  const tagged = 'left<wivyn-internal>hidden</wivyn-internal>right';
  for (let i = 1; i < tagged.length; i++) {
    const split = [tagged.slice(0, i), tagged.slice(i)].map(text => ({ type: 'text' as const, text }));
    const safe = sanitizeEntriesForPortableFork([entries[6]!], {
      classification,
      contributions: [[{ role: 'user', content: split, timestamp: 7 }]],
    });
    assert.match(JSON.stringify(safe), /leftright/);
  }
  const forked = sanitizeEntriesForPortableFork(entries, { classification, contributions });
  const serialized = JSON.stringify(forked);
  assert.doesNotMatch(serialized, /ORIGINAL_OMITTED_SECRET/);
  assert.doesNotMatch(serialized, /ORIGINAL_BEFORE_REPLACE/);
  assert.doesNotMatch(serialized, /ABORTED_PARTIAL_SHOULD_NOT_LEAK/);
  assert.doesNotMatch(serialized, /INTERNAL_REPORT_SECRET/);
  assert.doesNotMatch(serialized, /ROUTINE_TRIGGER_SECRET/);
  assert.doesNotMatch(serialized, /wivyn-file-ops|secret\.env|DROP_ME/);
  assert.doesNotMatch(serialized, /wivyn-working-state|split start|split end/);
  assert.match(serialized, /REPLACED_SAFE_TEXT/);
  assert.match(serialized, /Compacted summary/);
  assert.match(serialized, /Owner question/);
  assert.match(serialized, /visible tail/);
});

test('H16 + M1 + M2 + M3: working-state preserves all 6 open agent IDs, timeout normalization, wait schemas, and bounded reports', () => {
  // H16: 6 open completed agents with long descriptions must ALL keep their IDs in restored working state.
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    id: `agent-open-000${i + 1}`,
    status: 'completed',
    description: `Very long description ${i + 1} `.repeat(10),
  }));
  const reminder = renderWorkingStateReminder({
    compactionEntryId: 10,
    todos: [],
    tasks,
    totalTaskCount: 6,
    processes: [],
    recentFiles: [],
    originalDelegation: null,
    maxTokens: 160,
  });
  assert.ok(reminder);
  for (let i = 1; i <= 6; i++) {
    assert.match(reminder, new RegExp(`agent-open-000${i}`), `must keep open agent ${i} ID discoverable`);
  }

  // M1: Timeout normalization clamps values below min and rejects above max.
  assert.deepEqual(resolveWaitTimeoutMs(undefined), { ok: true, effectiveMs: 30_000, clampedUp: false });
  assert.deepEqual(resolveWaitTimeoutMs(500), { ok: true, effectiveMs: 10_000, clampedUp: true });
  assert.equal(resolveWaitTimeoutMs(9_999_999).ok, false);

  const parsedWait = WaitAgentResultSchema.parse({ message: 'Agent updates received.', timed_out: false });
  assert.deepEqual(WaitAgentDetailsSchema.parse(parsedWait), parsedWait);

  // M3: Bounded plain-text inter-agent report stays within 4,000 chars.
  const longProse = 'Detailed finding sentence. '.repeat(250);
  const body = buildFinalAnswerPayload({
    status: 'completed',
    answer: longProse,
  });
  assert.ok(body.length <= 4_000);
  const reportText = renderInterAgentPlainText({
    kind: 'FINAL_ANSWER',
    taskName: 'big_audit',
    senderPath: '/root/big_audit',
    payload: body,
    maxChars: 4_000,
  });
  assert.ok(reportText.length <= 4_000);
  assert.match(reportText, /Message Type: FINAL_ANSWER/);
});

test('long todo list keeps all six UUIDs and never exposes budget language', () => {
  const tasks = Array.from({ length: 6 }, () => ({
    id: randomUUID(),
    status: 'completed',
    description: 'x'.repeat(200),
  }));
  const text = renderWorkingStateReminder({
    compactionEntryId: 1,
    tasks,
    todos: Array.from({ length: 120 }, (_, i) => ({
      content: `long todo item ${i} `.repeat(4),
      status: 'pending' as const,
    })),
    processes: [],
    recentFiles: [],
    originalDelegation: null,
  })!;
  for (const task of tasks) assert.ok(text.includes(task.id));
  assert.doesNotMatch(text, /budget|token limit/i);
});

test('applyProjectEdit rejects unsafe symlink and traversal paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'project-edit-safe-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const edit = { relPath: 'script', action: 'write' as const, content: Buffer.from('new'), mode: 0o644 };
  await writeFile(join(root, 'script'), 'old');
  await symlink(join(root, 'missing'), join(root, 'link'));
  await symlink(root, join(root, 'ancestor'));
  for (const relPath of ['link', 'ancestor/missing', 'script/unsafe', '../escape']) {
    await assert.rejects(applyProjectEdit(root, { ...edit, relPath }));
  }
  await assert.rejects(lstat(join(root, 'missing')), { code: 'ENOENT' });
});
