import assert from 'node:assert/strict';
import test from 'node:test';
import type { SkillMetadata } from '@wivyn/contracts';
import { replacedSkills } from './skill-changes';

const skill = (name: string, id: string, enabled = false) => ({ id: id.repeat(64), name, description: name, path: `${name}/SKILL.md`, enabled }) as SkillMetadata;

test('a Skill whose file changed under the same name is reported as replaced', () => {
  const seen = new Map<string, string>();
  assert.deepEqual(replacedSkills(seen, [skill('notes', 'a', true), skill('daily', 'b')]), new Set());
  assert.deepEqual(replacedSkills(seen, [skill('notes', 'c'), skill('daily', 'b')]), new Set(['notes']));
  // Once seen, the new identity is the baseline.
  assert.deepEqual(replacedSkills(seen, [skill('notes', 'c'), skill('daily', 'b')]), new Set());
});
