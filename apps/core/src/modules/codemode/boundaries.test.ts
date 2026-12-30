import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NestedCallDoc, type TaskId } from '@earendil-works/pi-durable';
import {
  commandDigestOf,
  evaluateFullCommandForCheck,
  redactTierAText,
  redactTierAValue,
  sanitizeCodemodeCallRow,
} from '../../runtime/codemode-evidence.js';
import { BACKGROUND_CONTEXT } from '../../runtime/module.js';
import { collectNestedEvidence, IssuedDoc, safeStore, sanitizeToolResultFinal } from './helpers.js';

const redactors = { redactText: redactTierAText, redactValue: redactTierAValue };

test('compile-only options and quoted whitespace remain distinct in shell evidence', () => {
  for (const command of [
    'go test -c ./pkg',
    'go test ./pkg -c',
    'go test "-c" ./pkg',
    "go test ./pkg '-c'",
    'go test --c=true',
  ]) {
    assert.equal(evaluateFullCommandForCheck(command).commandEligibleForCheck, false);
  }
  assert.equal(evaluateFullCommandForCheck('go test ./pkg').commandMatchesKnownCheck, true);
  assert.equal(commandDigestOf('go    test ./pkg'), commandDigestOf('go test ./pkg'));
  assert.notEqual(commandDigestOf('go test -run "a  b"'), commandDigestOf('go test -run "a b"'));
});

test('sparse discovery IDs and calls beyond 256 are recovered without raw rows', async () => {
  const result = await collectNestedEvidence({
    parentTaskId: 1 as TaskId,
    parentCallId: 'cm',
    rawCalls: [],
    now: () => 1,
    callCtx: BACKGROUND_CONTEXT,
    redactors,
    snapshot: (async (token: unknown, _owner: unknown, key: unknown) => {
      if (token === IssuedDoc) return { count: 257 };
      if (token === NestedCallDoc && (key === 'c2' || key === 'c257'))
        return {
          kind: 'nested',
          taskId: key === 'c2' ? 2 : 257,
          result: { isError: false, diagnostics: [] },
        };
      return undefined;
    }) as never,
    getTask: (async () => ({
      input: { kind: 'nested', call: { name: 'write', arguments: { path: 'file' } } },
    })) as never,
  });
  assert.deepEqual(
    result.entries.map(e => e.nestedCallId),
    ['cm/c2', 'cm/c257'],
  );
  assert.equal(result.meta.hasEdit, true);
});

test('generated path digits are exempt only in the owning directory and still undergo exact redaction', () => {
  const dir = '/managed/tool-output/one';
  const stamp = '1798500000003';
  const path = dir + '/connector-example-' + stamp + '-deadbeef.txt';
  const result = { output: [{ type: 'text' as const, text: path }], details: { spillPath: path } };
  for (const [root, secret, expected] of [
    [dir, 'absent', path],
    [dir, 'example', path.replace('example', '[REDACTED]')],
    [dir, stamp, path.replace(stamp, '[REDACTED]')],
    [dir + '2', 'absent', path.replace(stamp, '[REDACTED]')],
  ] as const) {
    const clean = sanitizeToolResultFinal(
      result,
      {
        ...redactors,
        redactText: (text, ranges) => redactTierAText(text, ranges).replaceAll(secret, '[REDACTED]'),
      },
      { dirs: [root], sanitizeStructuredOutput: true },
    );
    assert.deepEqual(clean.output, [{ type: 'text', text: expected }]);
    assert.deepEqual(clean.details, { spillPath: expected });
  }
});

test('sensitive store keys are omitted without aliasing and cut previews never expose fragments', () => {
  const key = 'sk-ant-api03-SensitiveKey123456789012345678901234567890';
  assert.deepEqual(
    safeStore({ [key]: 1, '[REDACTED]': 2, password: 'sensitive', n: 4111111111111111 }, redactors),
    { '[REDACTED]': 2, password: '[REDACTED]', n: '[REDACTED]' },
  );
  const row = sanitizeCodemodeCallRow(
    {
      id: 1,
      name: 'read',
      args: 'x'.repeat(180) + 'partial-secret',
      error: 'e'.repeat(480) + 'partial-secret',
      status: 'error',
    },
    redactors,
  );
  assert.ok(row);
  assert.doesNotMatch(JSON.stringify(row), /partial-secret/);
});
