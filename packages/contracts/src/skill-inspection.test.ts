import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { DesktopRequestSchema, DesktopReplySchema } from './index.js';
import { SkillInstructionsRequestSchema, SkillInstructionsReplySchema, validateSkillInstructionsReply, MAX_SKILL_REPLY_BYTES, MAX_SKILL_REQUEST_BYTES } from './skill-inspection.js';

const request = { schemaVersion: 9 as const, id: randomUUID(), operation: 'skill_instructions_get' as const, input: { id: 'a'.repeat(64) } };
const value = { schemaVersion: 1, untrusted: true, skill: { id: request.input.id, name: 'local-skill', description: 'Fixture', path: 'local-skill/SKILL.md', enabled: true }, instructions: '中文🙂\n<script>inert</script>' };
const reply = { schemaVersion: 9, id: request.id, kind: 'skill_instructions_get', value };

test('private v9 is strict, fixed and additive to prior envelopes', () => {
  assert.ok(DesktopRequestSchema.safeParse(request).success);
  assert.ok(DesktopReplySchema.safeParse(reply).success);
  assert.ok(DesktopRequestSchema.safeParse({ schemaVersion: 5, id: randomUUID(), operation: 'skills_list', input: {} }).success);
  assert.ok(DesktopRequestSchema.safeParse({ schemaVersion: 8, id: randomUUID(), operation: 'pins_read', input: {} }).success);
  for (const invalid of [{ ...request, schemaVersion: 5 }, { ...request, operation: 'skills_read' }, { ...request, path: '/tmp/arbitrary' }, { ...request, input: { ...request.input, enabled: true } }, { ...request, input: { id: '../path' } }, { ...request, input: { id: 'a'.repeat(MAX_SKILL_REQUEST_BYTES) } }])
    assert.equal(SkillInstructionsRequestSchema.safeParse(invalid).success, false);
  for (const invalid of [{ ...reply, extra: true }, { ...reply, value: { ...value, untrusted: false } }, { ...reply, value: { ...value, skill: { ...value.skill, enabled: false } } }, { ...reply, kind: 'skills_list' }, { schemaVersion: 9, id: request.id, kind: 'error', code: '/private/os/error' }])
    assert.equal(SkillInstructionsReplySchema.safeParse(invalid).success, false);
});

test('reply binding rejects wrong correlation, wrong Skill, wrong kind and oversized complete input', () => {
  assert.deepEqual(validateSkillInstructionsReply(reply, request), reply);
  for (const invalid of [{ ...reply, id: randomUUID() }, { ...reply, value: { ...value, skill: { ...value.skill, id: 'b'.repeat(64) } } }, { ...reply, kind: 'skill_set' }, { ...reply, padding: '中'.repeat(MAX_SKILL_REPLY_BYTES) }])
    assert.throws(() => validateSkillInstructionsReply(invalid, request));
  // Maximum escaped canonical text/metadata still fits the complete envelope budget.
  const maximum = { ...reply, value: { ...value, skill: { ...value.skill, description: '"'.repeat(1024) }, instructions: '\u0001'.repeat(16384) } };
  assert.ok(Buffer.byteLength(JSON.stringify(maximum)) < MAX_SKILL_REPLY_BYTES);
  assert.ok(SkillInstructionsReplySchema.safeParse(maximum).success);
  assert.equal(SkillInstructionsReplySchema.safeParse({ ...reply, value: { ...value, instructions: 'x'.repeat(16385) } }).success, false);
});
