import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  consolidatorFingerprint, consolidatorIdentityKey, planAutomaticMemories,
  type AutoMemoryCandidate, type ConsolidatorInput, type ConsolidatorRecord,
} from './consolidator.js';

const candidate = (patch: Partial<AutoMemoryCandidate> = {}): AutoMemoryCandidate => ({
  category: 'decision', scope: { kind: 'global' }, identity: { subjectKey: 'Wivyn', attributeKey: 'desktop' },
  text: 'We use Electron', evidenceQuote: 'We use Electron', ...patch,
});
const record = (patch: Partial<ConsolidatorRecord> = {}): ConsolidatorRecord => ({
  id: 'existing-id', ...candidate(), authority: 'automatic', revision: 7, ...patch,
});
const plan = (candidates: readonly AutoMemoryCandidate[], patch: Partial<ConsolidatorInput> = {}) =>
  planAutomaticMemories({ candidates, existingRecords: [], suppressedIdentities: [], suppressedFingerprints: [], ...patch });
const actions = (input: ReturnType<typeof plan>) => input.map(decision => decision.action);
const correction = candidate({ text: 'We have now switched to Tauri', evidenceQuote: 'We have now switched to Tauri' });

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('empty input, bounded output and invalid bounds', () => {
  assert.deepEqual(plan([]), []);
  assert.throws(() => plan(Array(4).fill(candidate())), /planner_input_limit/);
  assert.throws(() => plan([], { existingRecords: Array(257).fill(record()) }), /planner_input_limit/);
  for (const patch of [{ text: '' }, { text: '😀'.repeat(1201) }, { evidenceQuote: '' }, { evidenceQuote: 'x'.repeat(4001) }]) {
    assert.deepEqual(actions(plan([candidate(patch)])), ['skip']);
  }
  assert.equal(plan([candidate({ text: '😀'.repeat(1200) })])[0]?.action, 'add');
});

test('NFKC, lowercase and Unicode code point identity bounds', () => {
  const first = candidate({ identity: { subjectKey: '  ＷＩＶＹＮ 项目 ', attributeKey: ' ＤＥＳＫＴＯＰ ' } });
  const second = candidate({ identity: { subjectKey: 'wivyn 项目', attributeKey: 'desktop' } });
  assert.equal(consolidatorIdentityKey(first), consolidatorIdentityKey(second));
  assert.doesNotThrow(() => consolidatorIdentityKey(candidate({ identity: { subjectKey: '😀'.repeat(80), attributeKey: 'a' } })));
  for (const key of ['', ' ', '😀'.repeat(81), 'ﬃ'.repeat(27)]) {
    assert.throws(() => consolidatorIdentityKey(candidate({ identity: { subjectKey: key, attributeKey: 'a' } })), /invalid_identity/);
  }
  assert.notEqual(consolidatorIdentityKey(candidate({ identity: { subjectKey: 'a,b', attributeKey: 'c' } })),
    consolidatorIdentityKey(candidate({ identity: { subjectKey: 'a', attributeKey: 'b,c' } })));
});

test('global, category and exact project case stay independent', () => {
  const project = candidate({ scope: { kind: 'project', projectKey: ' Wivyn ' } });
  const existing = record({ scope: { kind: 'project', projectKey: 'Wivyn' } });
  assert.deepEqual(actions(plan([project], { existingRecords: [existing] })), ['noop']);
  for (const c of [candidate(), candidate({ scope: { kind: 'project', projectKey: 'wivyn' } }),
    candidate({ scope: { kind: 'project', projectKey: 'Other' } }), { ...project, category: 'project_fact' as const }]) {
    assert.deepEqual(actions(plan([c], { existingRecords: [existing] })), ['add']);
    assert.notEqual(consolidatorIdentityKey(c), consolidatorIdentityKey(project));
  }
});

test('equivalent content ignores case/whitespace/NFKC and provenance', () => {
  const fromAnotherTurn = { ...candidate(), requestId: 'new-id', source: { kind: 'auto', requestId: 'other-id' } };
  assert.deepEqual(actions(plan([fromAnotherTurn], { existingRecords: [record({ text: '  We  use Ｅｌｅｃｔｒｏｎ ' })] })), ['noop']);
});

test('agreeing batch identities propose once, including repeated object references', () => {
  const c = candidate();
  assert.deepEqual(actions(plan([c, c, c])), ['add', 'noop', 'noop']);
  const variant = candidate({ text: ' WE use Ｅｌｅｃｔｒｏｎ ' });
  assert.equal(plan([c, variant]).filter(d => d.action === 'add').length, 1);
  assert.deepEqual(plan([c, variant]), plan([variant, c]));
});

test('conflicting batch identities all skip, independently of input order', () => {
  assert.deepEqual(actions(plan([candidate(), correction])), ['skip', 'skip']);
  assert.deepEqual(plan([candidate(), correction]), plan([correction, candidate()]));
});

test('manual legacy equivalent and suspected paraphrases never add', () => {
  const manual = record({ authority: 'user' });
  delete manual.identity;
  assert.deepEqual(actions(plan([candidate()], { existingRecords: [manual] })), ['noop']);
  assert.deepEqual(actions(plan([candidate({ text: 'We use Electron for our desktop application' })], { existingRecords: [manual] })), ['skip']);
  assert.deepEqual(actions(plan([candidate({ text: 'Wivyn desktop uses Electron' })], { existingRecords: [record({ ...manual, text: 'Wivyn desktop runs Electron' })] })), ['skip']);
  assert.deepEqual(actions(plan([candidate({ text: '项目使用桌面框架', evidenceQuote: '项目使用桌面框架' })],
    { existingRecords: [record({ ...manual, text: '项目采用桌面框架' })] })), ['skip']);
  assert.deepEqual(actions(plan([candidate({ text: 'Release cadence is weekly' })], { existingRecords: [manual] })), ['add']);
});

test('user authority overrides auto source, regardless of correction or record order', () => {
  const edited = { ...record({ authority: 'user' }), source: { kind: 'auto', requestId: 'original' } };
  assert.deepEqual(actions(plan([correction], { existingRecords: [edited] })), ['skip']);
  assert.deepEqual(actions(plan([candidate()], { existingRecords: [edited] })), ['noop']);
  const duplicate = record({ id: 'second' });
  assert.deepEqual(actions(plan([correction], { existingRecords: [edited, duplicate] })), ['skip']);
  assert.deepEqual(plan([correction], { existingRecords: [edited, duplicate] }), plan([correction], { existingRecords: [duplicate, edited] }));
});

test('only affirmative supported English/Chinese corrections update exact automatic identity', () => {
  for (const text of ['We have now switched to Tauri', '我们正式决定改为 Tauri', '我们已经改为 Tauri']) {
    const c = candidate({ text, evidenceQuote: text });
    assert.deepEqual(plan([c], { existingRecords: [record()] }), [
      { action: 'update', candidate: c, targetId: 'existing-id', expectedRevision: 7 },
    ]);
  }
  assert.deepEqual(actions(plan([correction], { existingRecords: [record({ identity: { subjectKey: 'other', attributeKey: 'desktop' } })] })), ['add']);
});

test('differing facts, speculative, negated, quoted and unsupported corrections skip', () => {
  for (const text of ['We use Tauri', 'If we have now switched to Tauri', 'We might switch to Tauri',
    'We have now switched to Tauri?', 'We have now switched to Tauri if approved',
    'We have now switched to Tauri; maybe Electron', '我们可能正式决定改为 Tauri', '我们没有正式决定改为 Tauri',
    '如果我们正式决定改为 Tauri', '“我们正式决定改为 Tauri”', 'They said: We have now switched to Tauri', 'We have now switched to Tauri or Electron',
    '我们正式决定改为 Tauri但还没确认', 'We have now switched to Tauri when approved']) {
    assert.deepEqual(actions(plan([candidate({ text, evidenceQuote: text })], { existingRecords: [record()] })), ['skip'], text);
  }
  assert.deepEqual(actions(plan([candidate({ text: 'Use Rust', evidenceQuote: correction.text })], { existingRecords: [record()] })), ['skip']);
  assert.deepEqual(actions(plan([correction], { existingRecords: [record({ revision: Number.MAX_SAFE_INTEGER })] })), ['skip']);
});

test('identity and scoped fingerprint suppression survive fresh source IDs and normalization', () => {
  const replay = { ...candidate({ text: ' WE  USE Ｅｌｅｃｔｒｏｎ ' }), requestId: 'fresh-random-uuid' };
  assert.deepEqual(actions(plan([replay], { suppressedIdentities: [consolidatorIdentityKey(candidate())] })), ['skip']);
  const newIdentity = { ...replay, identity: { subjectKey: 'new subject', attributeKey: 'new attribute' } };
  assert.deepEqual(actions(plan([newIdentity], { suppressedFingerprints: [consolidatorFingerprint(candidate())] })), ['skip']);
  assert.notEqual(consolidatorFingerprint(candidate()), consolidatorFingerprint(candidate({ scope: { kind: 'project', projectKey: 'Wivyn' } })));
  assert.deepEqual(actions(plan([correction], { existingRecords: [record()], suppressedIdentities: [consolidatorIdentityKey(correction)] })), ['skip']);
});

// PR #38 policy.ts at ec823aaf: golden SHA-256 fixtures independently computed from
// [[scope], category, subject, attribute] and [[scope], text], never from C's helpers.
const storedSuppressions = [
  { scope: { kind: 'global' } as const,
    identity: '907fbd1616440951afd2c6ecc347a0d164ce80909b4bc646b80aa76efdbf6052',
    fingerprint: 'f40ee8409bb7507ac509a7dc4e4662223c9b4f5656ebbfe38fe0afc892edb045' },
  { scope: { kind: 'project', projectKey: 'Wivyn' } as const,
    identity: '42d01d3acee0a37f0220228b96ce03d4ce63aa4a5fb1a1fe02995660fcd868a7',
    fingerprint: '86c81060308263f83e85b63cf9e971a787ad4b2e6d4d7b09afaeb7e347eb9739' },
  { scope: { kind: 'project', projectKey: 'wivyn' } as const,
    identity: 'c804b68d652946ec1bb28977bcfbfcfaa9304e1b136e512690d2ef8a52652175',
    fingerprint: '9702eb982734de7e3e47388a875666ed795d13aadc12845819f7df1e51e8aaaa' },
];

test('A-format persisted identity digests block normalized identities with fresh provenance', () => {
  for (const fixture of storedSuppressions) {
    const replay = { ...candidate({ scope: fixture.scope,
      identity: { subjectKey: ' ＷＩＶＹＮ ', attributeKey: ' ＤＥＳＫＴＯＰ ' } }),
      requestId: 'fresh-request', source: { kind: 'auto', conversationId: 'new-conversation', requestId: 'new-source-request' } };
    assert.equal(consolidatorIdentityKey(replay), fixture.identity);
    const [decision] = plan([replay], { suppressedIdentities: [fixture.identity] });
    assert.equal(decision?.action, 'skip');
    if (decision?.action === 'skip') assert.equal(decision.reason, 'suppressed');
    assert.deepEqual(actions(plan([{ ...correction, scope: fixture.scope }],
      { existingRecords: [record({ scope: fixture.scope })], suppressedIdentities: [fixture.identity] })), ['skip']);
  }
});

test('A-format persisted fingerprints block cross-category replay with changed identity and source', () => {
  for (const fixture of storedSuppressions) {
    for (const category of ['decision', 'preference', 'project_fact', 'experience'] as const) {
      const replay = { ...candidate({ scope: fixture.scope, category, text: '  WE\tUSE Ｅｌｅｃｔｒｏｎ ',
        identity: { subjectKey: 'new subject', attributeKey: 'new attribute' } }),
        requestId: 'fresh-request', source: { kind: 'auto', conversationId: 'fresh-conversation' } };
      assert.equal(consolidatorFingerprint(replay), fixture.fingerprint);
      const [decision] = plan([replay], { suppressedFingerprints: [fixture.fingerprint] });
      assert.equal(decision?.action, 'skip');
      if (decision?.action === 'skip') assert.equal(decision.reason, 'suppressed');
    }
  }
});

test('A-format suppressions preserve exact project label case and global/project separation', () => {
  for (const blocked of storedSuppressions) {
    for (const active of storedSuppressions.filter(fixture => fixture !== blocked)) {
      assert.deepEqual(actions(plan([candidate({ scope: active.scope })], {
        suppressedIdentities: [blocked.identity], suppressedFingerprints: [blocked.fingerprint],
      })), ['add']);
    }
  }
});

test('snapshot replan after user edit skips; target metadata never comes from model fields', () => {
  const spoof = { ...correction, targetId: 'attacker', expectedRevision: 99 };
  const first = plan([spoof], { existingRecords: [record()] })[0];
  assert.equal(first?.action, 'update');
  if (first?.action === 'update') { assert.equal(first.targetId, 'existing-id'); assert.equal(first.expectedRevision, 7); }
  assert.deepEqual(actions(plan([spoof], { existingRecords: [record({ revision: 8, authority: 'user' })] })), ['skip']);
});

test('capacity skips without eviction and reserves room for earlier planned adds', () => {
  const records = Array.from({ length: 256 }, (_, i) => record({ id: `id-${i}`, category: 'experience' }));
  assert.deepEqual(actions(plan([candidate()], { existingRecords: records })), ['skip']);
  const independent = candidate({ category: 'preference', text: 'Prefer concise answers' });
  assert.deepEqual(actions(plan([candidate(), independent], { existingRecords: records.slice(1) })).sort(), ['add', 'skip']);
});

test('uncertain cross-identity batch content skips, never guesses semantic identity', () => {
  const other = candidate({ identity: { subjectKey: 'desktop', attributeKey: 'framework' } });
  assert.deepEqual(actions(plan([candidate(), other])), ['skip', 'skip']);
});

test('deep-frozen snapshots are unchanged and sorting is stable across permutations', () => {
  const candidates = [candidate({ category: 'preference', text: 'Prefer brief replies' }), candidate(), candidate({ category: 'experience', text: 'Tests catch regressions' })];
  const input = freeze({ candidates, existingRecords: [record({ scope: { kind: 'project', projectKey: 'Other' } })], suppressedIdentities: [], suppressedFingerprints: [] });
  const before = JSON.stringify(input);
  const first = planAutomaticMemories(input);
  assert.deepEqual(first, planAutomaticMemories({ ...input, candidates: [...candidates].reverse() }));
  assert.deepEqual(first, planAutomaticMemories(input));
  assert.equal(JSON.stringify(input), before);
  assert.equal(first.length, 3);
});
