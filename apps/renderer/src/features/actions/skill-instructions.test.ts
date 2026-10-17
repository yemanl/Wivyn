import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SkillMetadata } from '@wivyn/contracts';
import { SkillInstructions } from '../../SkillInstructions.js';
const skill: SkillMetadata = { id: 'a'.repeat(64), name: 'local-skill', description: 'Not the body', path: 'local-skill/SKILL.md', enabled: true };
const render = (inspection: Parameters<typeof SkillInstructions>[0]['inspection'], connected = true) => renderToStaticMarkup(createElement(SkillInstructions, { inspection, connected, onClose() {}, onRetry() {} }));

test('Skill instructions render exact inert text and labelled keyboard controls, with truthful freshness and permission copy', () => {
  const html = render({ skill, status: 'available', value: { schemaVersion: 1, untrusted: true, skill, instructions: '<img src=x onerror="execute()">\n中文🙂' } }, false);
  assert.match(html, /aria-label="Skill instructions"/);
  assert.match(html, /role="region" aria-label="Local instruction body" tabindex="0"/);
  assert.match(html, /&lt;img/); assert.doesNotMatch(html, /<img|<script|<a /);
  for (const text of ['中文🙂', skill.id, skill.path, 'Retry instruction read', 'Close instruction viewer', 'Engine disconnected', 'last-read content', 'grants no permissions', 'no provider request', 'not historical model context']) assert.ok(html.includes(text));
  assert.doesNotMatch(html, /Not the body/);
});

test('loading and unavailable never render a body or description substitute', () => {
  const loading = render({ skill, status: 'loading' });
  assert.match(loading, /Loading instructions/); assert.match(loading, /aria-disabled="true"/);
  const failed = render({ skill, status: 'unavailable' });
  assert.match(failed, /role="alert"/); assert.match(failed, /Instructions unavailable/);
  for (const html of [loading, failed]) assert.doesNotMatch(html, /aria-label="Local instruction body"|Not the body/);
});
