import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, ANSWER } from './fixtures.js';

const fact = 'Wivyn uses Pi Durable as Agent Runtime and Electron + TypeScript for Desktop';
async function ask(page: Page, text: string, answer = ANSWER) {
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last().getByText(answer, { exact: true })).toBeVisible();
}
const memories = (page: Page) => page.evaluate(() => window.wivyn.memory.list());
async function terminalExtractions(directory: string, count: number) {
  await expect.poll(() => {
    const db = new DatabaseSync(join(directory, 'session.sqlite'), { readOnly: true });
    try { return Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'wivyn.memory.extract' AND status = 'terminal'").get()!.n); }
    finally { db.close(); }
  }).toBe(count);
}

test('automatic native Task saves after visible answer, independent B recalls via ToolTasks, edit/delete/suppression survive restart', async ({ desktop }) => {
  desktop.holdExtraction(true);
  let { page } = await desktop.launch();
  const a = (await page.getByLabel('Conversation ID').textContent())!;
  await ask(page, fact);
  await expect.poll(desktop.extractionCalls).toBe(1);
  expect(await memories(page)).toEqual([]);
  const completed = await page.evaluate(() => window.wivyn.getConversation());
  expect(completed.snapshot.requests[0]!.outcome.status).toBe('answered');
  desktop.holdExtraction(false);
  await expect.poll(async () => (await memories(page)).length).toBe(1);
  const saved = (await memories(page))[0]!;
  expect(saved.authority).toBe('automatic');
  expect(saved.source).toEqual({ kind: 'auto', conversationId: a, requestId: completed.snapshot.requests[0]!.requestId,
    evidenceHash: createHash('sha256').update(JSON.stringify([a, completed.snapshot.requests[0]!.requestId, fact, fact])).digest('hex') });
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect.poll(() => page.getByLabel('Conversation ID').textContent()).not.toBe(a);
  const b = (await page.getByLabel('Conversation ID').textContent())!;
  desktop.mode('memory');
  const before = desktop.requests().length;
  await ask(page, 'What technology does Wivyn use?', fact);
  const recall = desktop.requests().slice(before);
  expect(recall).toHaveLength(2);
  expect(recall[0]!.tools?.map(tool => tool.function.name).sort()).toEqual(['memory_read', 'memory_search', 'propose_routine']);
  expect(JSON.stringify(recall[0])).not.toContain(fact);
  expect(recall[1]!.messages.filter(message => message.role === 'tool').map(message => message.content).join()).toContain(saved.id);
  expect((await page.evaluate(id => window.wivyn.getConversation(id), b)).snapshot.requests).toHaveLength(1);
  await ask(page, `Read memory ${saved.id}`, fact);
  await desktop.capture('automatic-cross-conversation-native-recall');
  await desktop.stop();
  const db = new DatabaseSync(join(desktop.directory, 'session.sqlite'), { readOnly: true });
  try {
    expect(Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'wivyn.memory.extract' AND status = 'terminal'").get()!.n)).toBe(1);
    expect(Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE json_extract(record, '$.kind') = 'pi.tool' AND status = 'terminal'").get()!.n)).toBeGreaterThanOrEqual(2);
  } finally { db.close(); }
  desktop.mode('answer');
  ({ page } = await desktop.launch());
  expect(await memories(page)).toEqual([saved]);
  await ask(page, fact);
  await expect.poll(desktop.extractionCalls).toBe(2);
  await terminalExtractions(desktop.directory, 2);
  // Status polling through the UI is independent of provider/task execution.
  await expect.poll(async () => (await memories(page)).map(record => [record.id, record.revision])).toEqual([[saved.id, 1]]);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Automatic Memory', exact: true })).toBeChecked();
  await expect(page.getByText('Maintained by', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: `Edit memory: ${fact}`, exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('User corrected architecture. 用户维护。');
  await page.getByLabel('Category', { exact: true }).selectOption('decision');
  await page.getByLabel('Scope', { exact: true }).selectOption('global');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByText('Revision 2', { exact: false })).toBeVisible();
  const edited = (await memories(page))[0]!;
  expect(edited.authority).toBe('user');
  expect(edited.source).toEqual(saved.source);
  await page.getByRole('switch', { name: 'Automatic Memory', exact: true }).scrollIntoViewIfNeeded();
  const geometry = await page.locator('.memory-content').boundingBox();
  expect(geometry!.height).toBeGreaterThan(500);
  await desktop.capture('automatic-user-authority-and-toggle');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await ask(page, fact);
  await expect.poll(desktop.extractionCalls).toBe(3);
  await terminalExtractions(desktop.directory, 3);
  await desktop.stop();
  ({ page } = await desktop.launch());
  expect(await memories(page)).toEqual([edited]);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: `Delete memory: ${edited.text}`, exact: true }).click();
  await page.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
  await expect.poll(async () => (await memories(page)).length).toBe(0);
  await desktop.stop();
  ({ page } = await desktop.launch());
  desktop.mode('memory');
  await ask(page, 'What technology does Wivyn use after deletion?', 'No active memory found.');
  desktop.mode('answer');
  await ask(page, fact);
  await expect.poll(desktop.extractionCalls).toBe(4);
  await terminalExtractions(desktop.directory, 4);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  expect(await memories(page)).toEqual([]);
});

test('disabling in flight blocks writes, persists keyless and re-enabling processes only future completions', async ({ desktop }) => {
  desktop.holdExtraction(true);
  let { page } = await desktop.launch();
  await ask(page, fact);
  await expect.poll(desktop.extractionCalls).toBe(1);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  const control = page.getByRole('switch', { name: 'Automatic Memory', exact: true });
  await expect(control).toBeChecked();
  await control.click();
  await expect(control).not.toBeChecked();
  desktop.holdExtraction(false);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await ask(page, fact);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Automatic Memory', exact: true })).not.toBeChecked();
  expect(await memories(page)).toEqual([]);
  expect(desktop.extractionCalls()).toBe(1);
  await page.getByRole('switch', { name: 'Automatic Memory', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Automatic Memory', exact: true })).toBeChecked();
  await desktop.stop();
  ({ page } = await desktop.launch());
  expect(await memories(page)).toEqual([]);
  expect(desktop.extractionCalls()).toBe(1);
  await ask(page, fact);
  await expect.poll(async () => (await memories(page)).length).toBe(1);
  expect(desktop.extractionCalls()).toBe(2);
});

test('explicit English/Chinese corrections revise automatic memory, user editing locks authority and manual re-add works', async ({ desktop }) => {
  const { page } = await desktop.launch();
  await ask(page, 'I use Electron');
  await terminalExtractions(desktop.directory, 1);
  const first = (await memories(page))[0]!;
  await ask(page, 'We have now switched to Tauri');
  await terminalExtractions(desktop.directory, 2);
  expect((await memories(page))[0]!.text).toBe('We have now switched to Tauri');
  await ask(page, '我们正式决定改为 Electron');
  await terminalExtractions(desktop.directory, 3);
  const corrected = (await memories(page))[0]!;
  expect(corrected.id).toBe(first.id);
  expect(corrected.revision).toBe(3);
  expect(corrected.text).toBe('我们正式决定改为 Electron');
  expect(corrected.source).toEqual(first.source);
  expect(corrected.latestAutoEvidence?.requestId).not.toBe(first.source.kind === 'auto' ? first.source.requestId : '');
  await ask(page, 'If we have now switched to Tauri');
  expect(desktop.extractionCalls()).toBe(3);
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: `Edit memory: ${corrected.text}`, exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('User chose Electron.');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByText('Revision 4', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await ask(page, 'We have now switched to Tauri');
  await terminalExtractions(desktop.directory, 4);
  expect((await memories(page))[0]!.text).toBe('User chose Electron.');
  expect((await memories(page))[0]!.authority).toBe('user');
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'Delete memory: User chose Electron.', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
  await expect(page.getByText('No memories to show.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill('We have now switched to Tauri');
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit memory: We have now switched to Tauri', exact: true })).toBeVisible();
  expect((await memories(page))[0]!.source.kind).toBe('manual');
  await desktop.capture('automatic-bilingual-correction-and-manual-readd');
});
