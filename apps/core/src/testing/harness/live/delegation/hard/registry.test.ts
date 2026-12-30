import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allDelegationSuite,
  delegationSuite,
  diagnosticDelegationSuite,
  hardDelegationSuite,
  resolveDelegationSuite,
} from '../registry.js';

test('delegation registry preserves legacy 7-task suite and exports hard/diag/all suites', () => {
  assert.deepEqual(
    delegationSuite.map(item => item.id),
    ['queue', 'queue-brief', 'queue-handoff', 'source-research-comparison', 'travel-planning', 'rewind-failed-recovery', 'incident-review'],
  );
  assert.deepEqual(
    hardDelegationSuite.map(item => item.id),
    [
      'long-horizon-handoff',
      'multi-source-investigation',
      'personal-ops-loop',
      'interrupted-recovery',
    ],
  );
  assert.deepEqual(
    diagnosticDelegationSuite.map(item => item.id),
    ['multi-source-subagent-diag'],
  );
  assert.equal(
    allDelegationSuite.length,
    delegationSuite.length + hardDelegationSuite.length + diagnosticDelegationSuite.length,
  );
  const uniqueIds = new Set(allDelegationSuite.map(item => item.id));
  assert.equal(uniqueIds.size, allDelegationSuite.length);
});

test('resolveDelegationSuite maps suite names and rejects unknown names', () => {
  assert.equal(resolveDelegationSuite('legacy'), delegationSuite);
  assert.equal(resolveDelegationSuite('hard'), hardDelegationSuite);
  assert.equal(resolveDelegationSuite('diag'), diagnosticDelegationSuite);
  assert.equal(resolveDelegationSuite('all'), allDelegationSuite);
  assert.throws(() => resolveDelegationSuite('invalid'), /--suite must be one of/);
});
