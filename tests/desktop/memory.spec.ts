import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { openAgent, PrivateTransportRequiredError } from '../../apps/engine/src/agent.js';
import { providerFromEnvironment } from '../../apps/engine/src/provider.js';

const original = 'Wivyn uses Pi Durable and TypeScript.\nDo not replace its Agent Runtime.';
const updated = 'Wivyn uses Pi Durable 1.2.0 and strict TypeScript. 手动更新。';
async function save(page: Page, text = original) {
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await expect(page.getByLabel('Memory text', { exact: true })).toBeFocused();
  await page.getByLabel('Memory text', { exact: true }).fill(text);
  await page.getByLabel('Category', { exact: true }).selectOption('decision');
  await page.getByLabel('Scope', { exact: true }).selectOption('project');
  await page.getByLabel('Project label', { exact: true }).fill(' Wivyn ');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
}
async function ask(page: Page, message: string, answer: string) {
  await page.getByLabel('Message', { exact: true }).fill(message);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last().getByText(answer, { exact: true })).toBeVisible();
}

test('manual memory in A recalls through native tools in B, survives restart, edits and deletes durably', async ({ desktop }) => {
  let { page } = await desktop.launch();
  const a = await page.getByLabel('Conversation ID').textContent();
  await ask(page, 'A_ONLY_TRANSCRIPT_SENTINEL', 'Deterministic Pi Durable answer.');
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await save(page);
  await expect(page.getByRole('button', { name: `Edit memory: ${original}` })).toBeVisible();
  const saved = await page.evaluate(async () => (await window.wivyn.memory.list())[0]!);
  expect(saved.text).toBe(original);
  expect(saved.source.conversationId).toBe(a);
  expect(saved.revision).toBe(1);
  // Switching while mounted remounts with B's verified attribution.
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(async () => page.getByLabel('Conversation ID').textContent()).not.toBe(a);
  const b = (await page.getByLabel('Conversation ID').textContent())!;
  await expect(page.getByRole('heading', { name: 'Memories', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Memories', exact: true })).toBeFocused();
  desktop.mode('memory');
  const firstCall = desktop.requests().length;
  await ask(page, 'What technology does the Wivyn project use?', original);
  const recall = desktop.requests().slice(firstCall);
  expect(recall).toHaveLength(2);
  expect(recall[0]!.tools?.map(tool => tool.function.name).sort()).toEqual(['memory_read', 'memory_search', 'propose_routine']);
  expect(JSON.stringify(recall[0])).not.toContain(original);
  expect(JSON.stringify(recall)).not.toContain('A_ONLY_TRANSCRIPT_SENTINEL');
  expect(recall[1]!.messages.filter(message => message.role === 'tool').map(message => message.content).join()).toContain('Pi Durable');
  expect(recall[1]!.messages.filter(message => message.role === 'tool').map(message => message.content).join()).toContain(saved.id);
  expect((await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot.requests).toHaveLength(1);
  await desktop.capture('memory-cross-conversation-recall');
  await desktop.stop();
  const db = new DatabaseSync(join(desktop.directory, 'session.sqlite'), { readOnly: true });
  try { expect(Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'pi.tool' AND status = 'terminal'").get()!.n)).toBeGreaterThanOrEqual(1); }
  finally { db.close(); }

  ({ page } = await desktop.launch());
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.getByLabel('Active memories', { exact: true }).getByText(original, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(async () => page.getByLabel('Conversation ID').textContent()).not.toBe(b);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await ask(page, `Read memory ${saved.id}`, original);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: `Edit memory: ${original}` }).click();
  await page.getByLabel('Memory text', { exact: true }).fill(updated);
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByText('Revision 2', { exact: false })).toBeVisible();
  expect((await page.evaluate(id => window.wivyn.memory.get(id), saved.id))?.revision).toBe(2);
  await page.getByLabel('Search text', { exact: true }).fill('手动');
  await page.getByRole('button', { name: 'Search / reload', exact: true }).click();
  await expect(page.getByLabel('Active memories', { exact: true }).getByText(updated, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await ask(page, `Read memory ${saved.id} updated`, updated);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: `Delete memory: ${updated}` }).click();
  await expect(page.getByRole('button', { name: 'Cancel deletion', exact: true })).toBeFocused();
  const deletion = page.getByRole('group', { name: 'Delete this memory?', exact: true });
  await expect(deletion).toHaveAttribute('data-confirmation-tone', 'risk');
  await deletion.locator('.confirmation-source').scrollIntoViewIfNeeded();
  await expect(deletion.locator('.confirmation-source')).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-memory-delete-review');
  await deletion.getByRole('button', { name: 'Cancel deletion', exact: true }).focus();
  await expect(deletion.getByRole('button', { name: 'Confirm deletion', exact: true })).toBeInViewport({ ratio: 1 });
  await desktop.capture('t10-memory-delete-answers');
  await page.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
  await expect(page.getByText('No memories to show.', { exact: false })).toBeVisible();
  expect(await page.evaluate(id => window.wivyn.memory.get(id), saved.id)).toBeNull();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await ask(page, 'What technology does the Wivyn project use after deletion?', 'No active memory found.');
  await ask(page, `Read memory ${saved.id} deleted`, 'No active memory found.');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.getByText('No memories to show.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => window.wivyn.memory.list())).toEqual([]);
  await desktop.stop();
  await expect(openAgent({ dataDirectory: desktop.directory, transport: 'http', provider: providerFromEnvironment({}) })).rejects.toBeInstanceOf(PrivateTransportRequiredError);
});

test('keyless memory UI switches provenance, handles conflicts, keyboard/IME, media and compact layouts', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const a = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(async () => page.getByLabel('Conversation ID').textContent()).not.toBe(a);
  const b = (await page.getByLabel('Conversation ID').textContent())!;
  for (const [width, height] of [[760, 560], [900, 700]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width!, height!]);
    await expect(page.getByRole('button', { name: 'New memory', exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'New memory', exact: true }).focus();
  expect(await page.getByRole('button', { name: 'New memory', exact: true }).evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
  await page.keyboard.press('Enter');
  const input = page.getByLabel('Memory text', { exact: true });
  await input.fill('偏好中文 <script>not executable</script>');
  await input.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(input).toBeVisible();
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  const saved = await page.evaluate(async () => (await window.wivyn.memory.list())[0]!);
  expect(saved.source.conversationId).toBe(b);
  expect(saved.scope.kind).toBe('global');
  await page.getByRole('button', { name: `Edit memory: ${saved.text}` }).click();
  await input.fill('retained stale draft');
  await page.evaluate(id => window.wivyn.memory.update({ id, expectedRevision: 1, patch: { text: 'Concurrent edit' } }), saved.id);
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Discard draft and load latest', exact: true })).toBeVisible();
  await expect(input).toHaveValue('retained stale draft');
  await page.getByRole('button', { name: 'Discard draft and load latest', exact: true }).click();
  await expect(input).toHaveValue('Concurrent edit');
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Edit memory: Concurrent edit', exact: true })).toBeFocused();
  const rejected = await page.evaluate(async () => {
    const id = crypto.randomUUID();
    try { await window.wivyn.memory.create({ id, category: 'decision', scope: { kind: 'global' }, text: 'fabricated', source: { kind: 'manual', conversationId: crypto.randomUUID() } }); return false; } catch { return true; }
  });
  expect(rejected).toBe(true);
  expect(desktop.calls()).toBe(0);
  await desktop.capture('memory-keyless-conflict-compact');
});

for (const fault of ['memory-lost-ack', 'memory-uncertain'] as const) test(`memory write ${fault} reconciles or retries original identity without a false saved claim`, async ({ desktop }) => {
  const { page } = await desktop.launch({ keyless: true, fault });
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await save(page);
  if (fault === 'memory-uncertain') {
    await expect(page.getByRole('button', { name: 'Retry same request', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toBeDisabled();
    expect(await page.evaluate(() => window.wivyn.memory.list())).toEqual([]);
    await page.getByRole('button', { name: 'Retry same request', exact: true }).click();
  }
  await expect(page.getByRole('button', { name: `Edit memory: ${original}` })).toBeVisible();
  expect((await page.evaluate(() => window.wivyn.memory.list()))).toHaveLength(1);
});

test('memory CRUD stays independent of a slow model and pending admission journal', async ({ desktop }) => {
  desktop.mode('hold');
  const { page } = await desktop.launch({ fault: 'lost-ack', workspace: true });
  await page.getByLabel('Message', { exact: true }).fill('held A');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(desktop.calls).toBe(1);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await save(page);
  await expect(page.getByRole('button', { name: `Edit memory: ${original}` })).toBeVisible();
  expect(desktop.requests()[0]!.tools?.map(tool => tool.function.name).sort()).toEqual(['list_directory', 'memory_read', 'memory_search', 'propose_routine', 'propose_text_action', 'read_text_file', 'search_text']);
});

test('opening memory preserves the conversation draft and reading position', async ({ desktop }) => {
  const long = Array.from({ length: 100 }, (_, i) => `Synthetic history line ${i}.`).join('\n');
  desktop.answer(long);
  const { page } = await desktop.launch();
  await ask(page, 'Synthetic long reading fixture', long);
  const history = page.getByRole('region', { name: 'Scrollable conversation', exact: true });
  await history.evaluate(el => { el.scrollTop = 120; });
  await expect(page.getByRole('button', { name: 'Latest messages', exact: false })).toBeVisible();
  const top = await history.evaluate(el => el.scrollTop);
  await page.getByLabel('Message', { exact: true }).fill('Unsent draft survives memory management');
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(history).toBeHidden();
  await expect(page.getByLabel('Message', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Unsent draft survives memory management');
  await expect.poll(() => history.evaluate(el => el.scrollTop)).toBe(top);
});
