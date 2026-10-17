import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryModel } from './view-model';
import { record, TestClient } from './test-client';

// Node SSR has no stylesheet loader; production imports the real scoped CSS.
const hooks = registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith('/memory-ui.css')) return { format: 'module', source: '', shortCircuit: true };
  return nextLoad(url, context);
} });
const { MemoryPanel } = await import('./MemoryManager');
hooks.deregister();
const render = (model: MemoryModel) => renderToStaticMarkup(createElement(MemoryPanel, { model, onBack: () => {} }));
const setup = () => new MemoryModel(new TestClient([record()]), () => '00000000-0000-4000-8000-000000000002');
function assertLabels(html: string) {
  const labels = [...html.matchAll(/<label for="([^"]+)"/g)];
  assert.ok(labels.length >= 3);
  for (const match of labels) assert.ok(html.includes(`id="${match[1]}"`), `label ${match[1]} has an input`);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /role="alert"/);
  // Programmatic heading focus uses -1; native Tab order must have no positive overrides.
  assert.doesNotMatch(html, /tabindex="[1-9]/);
}

test('standalone rendering uses labelled native search controls, status regions and provider notice', () => {
  const html = render(setup()); assertLabels(html);
  assert.match(html, /aria-label="Search memories"/);
  assert.match(html, /<h2 tabindex="-1"[^>]*>Memories<\/h2>/);
  assert.match(html, />Back<\/button>/);
  assert.match(html, />New memory<\/button>/);
  assert.match(html, /configured model provider/);
  assert.match(html, /analyze completed conversations automatically/);
  assert.match(html, /additional provider request/);
  assert.match(html, /closing it or quitting can lose them/);
});

test('list safely renders Chinese/hostile text, categories, scope, provenance, dates and revision', async () => {
  const model = setup(); await model.reload();
  const html = render(model); assertLabels(html);
  assert.ok(html.includes('偏好中文 &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.doesNotMatch(html, /<script>/);
  for (const text of ['Preference', 'Global', 'Manual', 'No conversation attached', 'Created', 'Updated', 'Revision 1']) assert.ok(html.includes(text));
  assert.match(html, /aria-label="Edit memory:/);
  assert.match(html, /aria-label="Delete memory:/);
});

test('create/edit forms have real labels, native save/cancel and project semantics', () => {
  const model = setup(); model.create();
  model.change({ text: '中文', category: 'experience', scopeKind: 'project', projectKey: 'Wivyn' });
  const html = render(model); assertLabels(html);
  assert.match(html, /aria-label="Create memory"/);
  assert.match(html, /<textarea[^>]+required=""/);
  assert.match(html, /1–1,200 Unicode/);
  assert.match(html, /<option value="experience" selected="">Experience/);
  assert.match(html, /Project label<\/label>/);
  assert.match(html, /do not authorize access/);
  assert.match(html, /type="submit"[^>]*>Save memory/);
  assert.match(html, />Cancel<\/button>/);
});

test('deletion view displays explicit confirmation, safe cancel and truthful deletion notice', () => {
  const model = setup(); model.requestDelete(record());
  const html = render(model);
  assert.match(html, /role="group" aria-labelledby=/);
  assert.match(html, /Delete this memory\?/);
  assert.match(html, /Cancel deletion/);
  assert.match(html, /Confirm deletion/);
  assert.match(html, /does not securely erase/);
  assert.match(html, /raw history, SQLite history, or backups/);
});

test('uncertain write renders locked draft, check/retry actions and no saved claim', async () => {
  const client = new TestClient(); client.failWrite = 'before'; client.failRead = true;
  const model = new MemoryModel(client, () => '00000000-0000-4000-8000-000000000002');
  model.create(); model.change({ text: 'Retained draft', category: 'preference', scopeKind: 'global', projectKey: '' });
  await model.save();
  const html = render(model);
  assert.match(html, /<fieldset disabled="">/);
  assert.match(html, /Retained draft/);
  assert.match(html, /Check write status/);
  assert.match(html, /Retry same request/);
  assert.doesNotMatch(html, /Memory saved|PRIVATE/);
});

test('project and conversation provenance are displayed as text; stale edit shows refreshed record beside draft', async () => {
  const original = record({ scope: { kind: 'project', projectKey: '<project>' }, source: { kind: 'manual', conversationId: '00000000-0000-4000-8000-000000000002' } });
  const client = new TestClient([original]);
  const model = new MemoryModel(client, () => '00000000-0000-4000-8000-000000000003');
  await model.reload();
  assert.match(render(model), /Project: &lt;project&gt;/);
  assert.match(render(model), /Manual · Conversation 00000000-0000-4000-8000-000000000002/);
  model.edit(original); model.change({ text: 'My retained draft', category: 'decision', scopeKind: 'global', projectKey: '' });
  client.records[0] = { ...original, revision: 2, text: 'Refreshed text' };
  await model.save();
  const html = render(model);
  assert.match(html, /Conflict: memory changed/);
  assert.match(html, /Current record: Refreshed text/);
  assert.match(html, /My retained draft/);
  assert.match(html, /Discard draft and load latest/);
  assert.match(html, /disabled="">Save memory/);
});

test('only automatic-origin records offer on-demand source inspection including user-maintained records; list does not read sources', async () => {
  const client = new TestClient([record(), record({ id: '00000000-0000-4000-8000-000000000003', source: { kind: 'auto', conversationId: '00000000-0000-4000-8000-000000000010', requestId: '00000000-0000-4000-8000-000000000020', evidenceHash: 'a'.repeat(64) }, authority: 'user', identity: { subjectKey: 'owner', attributeKey: 'preference' } })]);
  const model = new MemoryModel(client, () => '00000000-0000-4000-8000-000000000002'); await model.reload();
  let reads = 0;
  const html = renderToStaticMarkup(createElement(MemoryPanel, { model, onBack: () => {}, readSource: async () => { reads++; throw Error('No prefetch'); } }));
  assert.equal((html.match(/>Inspect automatic sources<\/button>/g) ?? []).length, 1);
  assert.equal(reads, 0);
  assert.doesNotMatch(html, /Saved automatic sources/);
});

test('source inspector labels saved text and attribution truthfully, escapes HTML and retains text with disconnect warning', async () => {
  const { SourceInspector } = await import('./SourceInspector');
  const { captureInspection } = await import('./source-inspection');
  const inspection = captureInspection(record({ source: { kind: 'auto', conversationId: '00000000-0000-4000-8000-000000000010', requestId: '00000000-0000-4000-8000-000000000020', evidenceHash: 'a'.repeat(64) }, authority: 'user', identity: { subjectKey: 'owner', attributeKey: 'preference' } }))!;
  inspection.sources[0]!.result = { status: 'available', message: '中文 😀\n<script>inert</script>' };
  const html = renderToStaticMarkup(createElement(SourceInspector, { inspection, connected: false, onClose: () => {}, onRetry: () => {} }));
  for (const phrase of ['User-maintained', 'Original automatic source', 'Evidence hash', 'not reconstructed extraction quotes', 'not verified here', 'Engine disconnected', 'may be stale', 'Close source inspector', 'Retry unavailable sources']) assert.ok(html.includes(phrase), phrase);
  assert.match(html, /中文 😀\n&lt;script&gt;inert&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /role="region"[^>]+tabindex="0"/);
  assert.match(html, /aria-disabled="true"/);
});
