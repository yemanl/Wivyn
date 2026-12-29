import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssistantMessage, ToolResultMessage } from '@earendil-works/pi-ai';
import type { EntryRecord } from '@earendil-works/pi-durable';
import {
  boundNestedEvidenceWithMeta,
  buildNestedEvidenceFromToolResult,
} from '../../runtime/codemode-evidence.js';
import { extractTurnCompletionEvidence } from '../conversations/evidence.js';

test('H3 + H4 + H5 + M4: concurrent ordering, pre-truncation command checks, edit preservation past 200 calls, failed-script evidence, and mixed process verification', async () => {
  // 1. H3: Concurrent overlapping edit and verification + ambiguous ordering are classified as stale
  const overlappingEntries: EntryRecord[] = [
    {
      id: 1,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'Fix app.js and verify with `node --check app.js`.', timestamp: 1 }],
    } as unknown as EntryRecord,
    {
      id: 2,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'cm-overlap', name: 'codemode', arguments: { code: '...' } }],
          stopReason: 'toolUse',
          timestamp: 2,
        } as unknown as AssistantMessage,
      ],
    } as unknown as EntryRecord,
    {
      id: 3,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'cm-overlap',
          toolName: 'codemode',
          content: [{ type: 'text', text: 'Script completed' }],
          isError: false,
          timestamp: 3,
          details: {
            calls: [],
            nestedEvidenceMeta: { parentTaskId: 't1', totalCalls: 2, hasEdit: true },
            nestedEvidence: [
              // Verification started at seq 2 BEFORE edit ended at seq 3!
              {
                executionId: 't1:n1',
                parentTaskId: 't1',
                nestedCallId: 'cm-overlap/c1',
                toolName: 'edit',
                arguments: { path: 'app.js' },
                isError: false,
                exitCode: null,
                outputSnippet: 'ok',
                timestamp: 3,
                startSeq: 1,
                endSeq: 3,
              },
              {
                executionId: 't1:n2',
                parentTaskId: 't1',
                nestedCallId: 'cm-overlap/c2',
                toolName: 'bash',
                arguments: { command: 'node --check app.js' },
                isError: false,
                exitCode: 0,
                outputSnippet: '',
                timestamp: 4,
                startSeq: 2,
                endSeq: 4,
              },
            ],
          },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
  ];
  const overlapOut = extractTurnCompletionEvidence({
    requestId: 'req-overlap',
    ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
    entries: [...overlappingEntries, overlappingEntries[2]!],
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: 4,
    now: 10,
  }).evidence;
  assert.equal(overlapOut.filesEdited.length, 1);
  assert.equal(overlapOut.staleVerification, true);
  assert.deepEqual(overlapOut.gaps, ['stale_verification']);

  // Ambiguous ordering (missing startSeq/endSeq after partial crash recovery) -> conservatively stale!
  const ambiguousEntries = structuredClone(overlappingEntries);
  const ambNested = (
    (ambiguousEntries[2]!.model![0] as ToolResultMessage).details as {
      nestedEvidence: Array<Record<string, unknown>>;
    }
  ).nestedEvidence;
  delete ambNested[0]!.startSeq;
  delete ambNested[0]!.endSeq;
  ambNested[0]!.orderAmbiguous = true;
  const ambOut = extractTurnCompletionEvidence({
    requestId: 'req-amb',
    ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
    entries: ambiguousEntries,
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: 4,
    now: 10,
  }).evidence;
  assert.equal(
    ambOut.staleVerification,
    true,
    'ambiguous recovered ordering must conservatively classify as stale',
  );

  // 2. H4: Long command with trailing `|| true` past 1,024 chars must NOT classify as passing verification
  const longMaskedCmd = `pnpm test ${'a'.repeat(1100)} || true`;
  const builtMasked = buildNestedEvidenceFromToolResult({
    executionId: 't2:n2',
    parentTaskId: 't2',
    nestedCallId: 'cm-h4/c2',
    toolName: 'bash',
    rawArgs: { command: longMaskedCmd },
    result: { output: [{ type: 'text', text: 'ok' }], isError: false, details: { exitCode: 0 } },
    timestamp: 5,
    startSeq: 3,
    endSeq: 4,
    redact: s => s,
  });
  assert.equal(builtMasked.commandEligibleForCheck, false);
  assert.equal(builtMasked.commandTruncated, true);

  const maskedEntries: EntryRecord[] = [
    overlappingEntries[0]!,
    overlappingEntries[1]!,
    {
      id: 3,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'cm-overlap',
          toolName: 'codemode',
          content: [{ type: 'text', text: 'Script completed' }],
          isError: false,
          timestamp: 5,
          details: {
            calls: [],
            nestedEvidence: [
              {
                executionId: 't2:n1',
                parentTaskId: 't2',
                nestedCallId: 'cm-h4/c1',
                toolName: 'edit',
                arguments: { path: 'app.js' },
                isError: false,
                exitCode: null,
                outputSnippet: 'ok',
                timestamp: 3,
                startSeq: 1,
                endSeq: 2,
              },
              builtMasked,
            ],
          },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
  ];
  const maskedOut = extractTurnCompletionEvidence({
    requestId: 'req-masked',
    ownerMessage: 'Fix app.js and verify with tests.',
    entries: maskedEntries,
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: 4,
    now: 10,
  }).evidence;
  assert.equal(maskedOut.lastPassingVerificationEntryId, null);
  assert.deepEqual(maskedOut.gaps, ['unverified_changes']);

  // H4: 1 edit followed by 205 bash calls MUST NEVER evict the edit, and marks incomplete evidence
  const manyCalls = [
    buildNestedEvidenceFromToolResult({
      executionId: 't3:e1',
      parentTaskId: 't3',
      nestedCallId: 'cm-many/c1',
      toolName: 'edit',
      rawArgs: { path: 'important.ts' },
      result: { output: [{ type: 'text', text: 'ok' }], isError: false },
      timestamp: 1,
      startSeq: 1,
      endSeq: 2,
      redact: s => s,
    }),
    ...Array.from({ length: 205 }, (_, i) =>
      buildNestedEvidenceFromToolResult({
        executionId: `t3:b${i + 2}`,
        parentTaskId: 't3',
        nestedCallId: `cm-many/c${i + 2}`,
        toolName: 'bash',
        rawArgs: { command: `echo ${i}` },
        result: { output: [{ type: 'text', text: String(i) }], isError: false },
        timestamp: 2 + i,
        startSeq: 3 + i * 2,
        endSeq: 4 + i * 2,
        redact: s => s,
      }),
    ),
  ];
  const { entries: boundedMany, meta: metaMany } = boundNestedEvidenceWithMeta(manyCalls, {
    maxItems: 200,
    parentTaskId: 't3',
  });
  assert.ok(
    boundedMany.some(e => e.toolName === 'edit' && e.arguments.path === 'important.ts'),
    'first edit must NEVER be evicted by 205 subsequent bash calls',
  );
  assert.equal(metaMany.hasEdit, true);
  assert.equal(metaMany.hasIncompleteEvidence, true);

  // H4: >100 observedChanges marks observedChangesTruncated + hasIncompleteEvidence
  const manyChangesBash = buildNestedEvidenceFromToolResult({
    executionId: 't4:b1',
    parentTaskId: 't4',
    nestedCallId: 'cm-obs/c1',
    toolName: 'bash',
    rawArgs: { command: 'touch files' },
    result: {
      output: [{ type: 'text', text: '' }],
      isError: false,
      details: { observedChanges: Array.from({ length: 120 }, (_, i) => `f${i}.txt`) },
    },
    timestamp: 1,
    startSeq: 1,
    endSeq: 2,
    redact: s => s,
  });
  assert.equal(manyChangesBash.observedChangesTruncated, true);
  const { meta: obsMeta } = boundNestedEvidenceWithMeta([manyChangesBash], { parentTaskId: 't4' });
  assert.equal(obsMeta.hasIncompleteEvidence, true);

  // 3. H5: Abrupt error without nestedEvidenceMeta is treated as unknown effects (never silently zero effects)
  const abruptErrorEntries: EntryRecord[] = [
    overlappingEntries[0]!,
    overlappingEntries[1]!,
    {
      id: 3,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'cm-overlap',
          toolName: 'codemode',
          content: [{ type: 'text', text: 'Tool codemode threw' }],
          isError: true,
          timestamp: 5,
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
  ];
  const abruptOut = extractTurnCompletionEvidence({
    requestId: 'req-abrupt',
    ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
    entries: abruptErrorEntries,
    candidateAnswerText: 'Done.',
    lastAnswerEntryId: 4,
    now: 10,
  }).evidence;
  assert.equal(abruptOut.hasUnknownShellEffects, true);

  // 4. M4: Cross-script process verification: nested edit -> nested process_start -> direct process_output
  const mixedFreshEntries: EntryRecord[] = [
    {
      id: 1,
      kind: 'pi.user',
      model: [{ role: 'user', content: 'Fix app.js and verify with `node --check app.js`.', timestamp: 1 }],
    } as unknown as EntryRecord,
    {
      id: 2,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'cm-proc', name: 'codemode', arguments: { code: '...' } }],
          stopReason: 'toolUse',
          timestamp: 2,
        } as unknown as AssistantMessage,
      ],
    } as unknown as EntryRecord,
    {
      id: 3,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'cm-proc',
          toolName: 'codemode',
          content: [{ type: 'text', text: 'Script completed' }],
          isError: false,
          timestamp: 3,
          details: {
            calls: [],
            nestedEvidence: [
              {
                executionId: 'tp:n1',
                parentTaskId: 'tp',
                nestedCallId: 'cm-proc/c1',
                toolName: 'edit',
                arguments: { path: 'app.js' },
                isError: false,
                exitCode: null,
                outputSnippet: 'ok',
                timestamp: 3,
                startSeq: 1,
                endSeq: 2,
              },
              {
                executionId: 'tp:n2',
                parentTaskId: 'tp',
                nestedCallId: 'cm-proc/c2',
                toolName: 'process_start',
                arguments: { command: 'node --check app.js' },
                isError: false,
                exitCode: null,
                outputSnippet: 'started',
                timestamp: 4,
                startSeq: 3,
                endSeq: 4,
                processDetails: { id: 'proc-1', status: 'running', command: 'node --check app.js' },
              },
            ],
          },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
    {
      id: 4,
      kind: 'pi.assistant',
      model: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'po-1', name: 'process_output', arguments: { id: 'proc-1' } }],
          stopReason: 'toolUse',
          timestamp: 5,
        } as unknown as AssistantMessage,
      ],
    } as unknown as EntryRecord,
    {
      id: 5,
      kind: 'pi.tool-result',
      model: [
        {
          role: 'toolResult',
          toolCallId: 'po-1',
          toolName: 'process_output',
          content: [{ type: 'text', text: 'exited 0' }],
          isError: false,
          timestamp: 6,
          details: { id: 'proc-1', status: 'exited', exitCode: 0, command: 'node --check app.js' },
        } as unknown as ToolResultMessage,
      ],
    } as unknown as EntryRecord,
  ];
  const mixedFreshOut = extractTurnCompletionEvidence({
    requestId: 'req-mixed-fresh',
    ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
    entries: mixedFreshEntries,
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: 6,
    now: 10,
  }).evidence;
  assert.equal(
    mixedFreshOut.staleVerification,
    false,
    'process_start after nested edit collected via direct process_output must be fresh',
  );
  assert.deepEqual(mixedFreshOut.gaps, []);

  // Conversely: nested process_start BEFORE nested edit collected via direct process_output -> stale!
  const mixedStaleEntries = structuredClone(mixedFreshEntries);
  const nestedEv = (
    (mixedStaleEntries[2]!.model![0] as ToolResultMessage).details as {
      nestedEvidence: Array<{ startSeq: number; endSeq: number }>;
    }
  ).nestedEvidence;
  nestedEv[0]!.startSeq = 3;
  nestedEv[0]!.endSeq = 4;
  nestedEv[1]!.startSeq = 1;
  nestedEv[1]!.endSeq = 2;
  const mixedStaleOut = extractTurnCompletionEvidence({
    requestId: 'req-mixed-stale',
    ownerMessage: 'Fix app.js and verify with `node --check app.js`.',
    entries: mixedStaleEntries,
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: 6,
    now: 10,
  }).evidence;
  assert.equal(
    mixedStaleOut.staleVerification,
    true,
    'process_start before nested edit collected via direct process_output must be stale',
  );
  assert.deepEqual(mixedStaleOut.gaps, ['stale_verification']);
});

test('a reused provider ID cannot transfer shell effects or overwrite a different redacted check', () => {
  const entries = [1, 2].flatMap(id => {
    const evidence = buildNestedEvidenceFromToolResult({
      executionId: 'parent-' + id + ':' + id,
      parentTaskId: 'parent-' + id,
      nestedTaskId: String(id),
      nestedCallId: 'same/c1',
      toolName: 'bash',
      rawArgs: { command: 'go test -run "selector ' + id + '"' },
      result: { isError: id === 1, details: { exitCode: id === 1 ? 1 : 0 } },
      timestamp: id,
      startSeq: 1,
      endSeq: 2,
      redact: value => value.replace(/selector \d/, '[REDACTED]'),
    });
    return [
      {
        id: id * 2,
        kind: 'pi.assistant',
        model: [
          { role: 'assistant', content: [{ type: 'toolCall', id: 'same', name: 'codemode', arguments: {} }] },
        ],
      },
      {
        id: id * 2 + 1,
        kind: 'pi.tool-result',
        model: [
          {
            role: 'toolResult',
            toolCallId: 'same',
            toolName: 'codemode',
            content: [],
            isError: false,
            details: { nestedEvidence: [evidence] },
          },
        ],
      },
    ] as unknown as EntryRecord[];
  });
  const { evidence } = extractTurnCompletionEvidence({
    requestId: 'repeat',
    ownerMessage: 'Fix and verify.',
    entries,
    turnChanges: {
      requestId: 'repeat',
      files: [],
      hasUnknownEffects: false,
      turnBlobBytes: 0,
      shellFailures: [{ taskId: '1', observedChanges: ['first.ts'], fileStates: [] }],
    },
    candidateAnswerText: 'Fixed and verified.',
    lastAnswerEntryId: null,
    now: 10,
  });
  assert.deepEqual(
    evidence.filesEdited.map(f => f.path),
    ['first.ts'],
  );
  assert.equal(evidence.verifications.length, 2);
  assert.equal(evidence.verifications[0]!.command, evidence.verifications[1]!.command);
  assert.equal(evidence.lastPassingVerificationEntryId, null);
});
