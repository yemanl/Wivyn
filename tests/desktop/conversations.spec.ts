import { captureDesign } from './design-capture.js';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PendingJournalSchema, SubmissionSchema } from '@wivyn/contracts';
import { test, expect, ANSWER } from './fixtures.js';

import { randomUUID } from 'node:crypto';
import { openAgent } from '../../apps/engine/src/agent.js';
import { providerFromEnvironment } from '../../apps/engine/src/provider.js';

const editorName = { name: 'Message', exact: true };
test('conversations: independent held work, drafts, metadata, selection and full app recovery', async ({ desktop }) => {
  desktop.mode('hold');
  desktop.answer((ANSWER + '\n').repeat(80));
  let { app, page } = await desktop.launch();
  const a = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editorName).fill('A held request');
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('Admitted — awaiting committed answer');
  await expect.poll(desktop.calls).toBe(1);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toBeAttached();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(a!);
  const b = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('textbox', { name: 'Conversation title' }).fill('B independent');
  await captureDesign(desktop, app, page, 'conversation-management-rename', page.getByRole('textbox', { name: 'Conversation title' }));
  await page.getByRole('button', { name: 'Save title' }).click();
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText('B independent');
  await page.getByRole('textbox', editorName).fill('B unsent draft');
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a!);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('A held request');
  await expect(page.getByRole('textbox', editorName)).toHaveValue('');
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'B independent', exact: true }).click();
  await expect(page.getByRole('textbox', editorName)).toHaveValue('B unsent draft');
  desktop.mode('answer');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).not.toContainText('A held request');
  expect(desktop.calls()).toBe(2);
  const history = page.getByRole('region', { name: 'Scrollable conversation', exact: true });
  await history.evaluate(element => { element.scrollTop = 120; element.dispatchEvent(new Event('scroll')); });
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a!);
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'B independent', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(b!);
  await expect.poll(() => history.evaluate(element => element.scrollTop)).toBe(120);
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  await expect(page.locator('.connection[role=status]')).toContainText('Archived · Restore to send a new message');
  await page.getByRole('textbox', editorName).fill('Draft in archived B');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await desktop.capture('multi-archived');
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(page.getByLabel('Conversation ID')).toHaveText(b!);
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText('B independent');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'Conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a!);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  expect(desktop.calls()).toBe(3);
  const created = await page.evaluate(async () => {
    const id = crypto.randomUUID();
    const [first, retry] = await Promise.all([window.wivyn.createConversation(id), window.wivyn.createConversation(id)]);
    const list = await window.wivyn.listConversations();
    return { first, retry, count: list.conversations.filter(item => item.conversationId === id).length };
  });
  expect(created.retry).toEqual(created.first);
  expect(created.count).toBe(1);
  await desktop.capture('multi-recovered');
});

for (const fault of ['lost-ack', 'before-admission'] as const) test(`conversations: ${fault} journal survives navigation with two submissions and restart`, async ({ desktop }) => {
  let { page } = await desktop.launch({ fault });
  const a = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editorName).fill('A original ambiguous input');
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const first = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'))).submissions[0]!;
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toBeAttached();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(a!);
  const b = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editorName).fill('B independent input');
  await page.getByRole('textbox', editorName).press('Enter');
  if (fault === 'before-admission') await expect(page.getByRole('alert')).toContainText('Admission unknown');
  else await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  const journal = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')));
  expect(journal.submissions.find(item => item.conversationId === a)).toEqual(first);
  if (fault === 'before-admission') {
    expect(journal.submissions).toHaveLength(2);
    const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
    process.kill(owner, 'SIGTERM');
    await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
    await expect(page.getByRole('textbox', editorName)).toHaveValue('B independent input');
    await expect(page.getByRole('button', { name: 'Retry admission', exact: true })).toBeDisabled();
    expect(PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')))).toEqual(journal);
  }
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(page.getByLabel('Conversation ID')).toHaveText(b!);
  if (fault === 'before-admission') await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('B independent input');
  const list = await page.evaluate(() => window.wivyn.listConversations());
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'Conversation', exact: true }).first().click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(a!);
  if (fault === 'before-admission') {
    await expect(page.getByRole('textbox', editorName)).toHaveValue(first.message);
    await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  }
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('A original ambiguous input');
  const result = await page.evaluate(id => window.wivyn.getConversation(id), a!);
  expect(result.snapshot.requests[0]?.requestId).toBe(first.requestId);
  expect(list.conversations).toHaveLength(2);
  await expect.poll(desktop.calls).toBe(2);
});

test('conversations: actual legacy SQLite and single journal upgrade through private IPC', async ({ desktop }) => {
  const legacy = await desktop.seedLegacy();
  let { page } = await desktop.launch({ keyless: true });
  await expect(page.getByLabel('Conversation ID')).toHaveText(legacy.conversationId);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  await expect(page.getByRole('textbox', editorName)).toHaveValue(legacy.pending.message);
  await expect(page.getByRole('button', { name: 'Retry admission', exact: true })).toBeDisabled();
  await desktop.stop();
  ({ page } = await desktop.launch());
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem').last()).toContainText(ANSWER);
  const recovered = await page.evaluate(() => window.wivyn.getConversation());
  expect(recovered.snapshot.requests[1]?.requestId).toBe(legacy.pending.requestId);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(2);
  expect(desktop.calls()).toBe(2);
});

test('conversations: new native conversation has authorized tools without leaking results into root', async ({ desktop }) => {
  desktop.mode('tools');
  let { page } = await desktop.launch({ workspace: true });
  const root = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toBeAttached();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(root!);
  const second = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', editorName).fill('Read report.txt in the second conversation');
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('SYNTHETIC_WORKSPACE_FACT_42');
  const first = await page.evaluate(id => window.wivyn.getConversation(id), root!);
  expect(first.snapshot.requests).toEqual([]);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(second!);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('SYNTHETIC_WORKSPACE_FACT_42');
  expect(desktop.calls()).toBe(2);
});


test('conversations: B commits while A lost ACK is still pending, then both recover once', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'lost-ack' });
  const a = (await page.getByLabel('Conversation ID').textContent())!;
  const b = await page.evaluate(async () => {
    const entry = await window.wivyn.createConversation(crypto.randomUUID());
    await window.wivyn.updateConversation({ action: 'rename', conversationId: entry.conversationId, title: 'B during ACK' });
    return entry.conversationId;
  });
  const input = SubmissionSchema.parse({ schemaVersion: 1, conversationId: a, requestId: randomUUID(), message: 'A waiting for ACK' });
  await page.evaluate(input => {
    (globalThis as any).ackSettled = false;
    void window.wivyn.submitMessage(input).catch(() => {}).finally(() => { (globalThis as any).ackSettled = true; });
  }, input);
  await expect.poll(desktop.calls).toBe(1);
  await expect.poll(async () => JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).submissions).toEqual([input]);
  await page.getByRole('navigation', { name: 'Saved conversations' }).getByRole('button', { name: 'B during ACK', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).toHaveText(b);
  await page.getByRole('textbox', editorName).fill('B commits before A timeout');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  expect(await page.evaluate(() => (globalThis as any).ackSettled)).toBe(false);
  const selected = await page.evaluate(() => window.wivyn.listConversations());
  expect(selected.selectedConversationId).toBe(b);
  expect(PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'))).submissions).toEqual([input]);
  await test.step('Quit while A lost ACK remains pending', () => desktop.stop());
  ({ page } = await desktop.launch());
  for (const [id, message] of [[a, input.message], [b, 'B commits before A timeout']]) {
    const state = await page.evaluate(id => window.wivyn.getConversation(id), id!);
    expect(state.snapshot.requests).toHaveLength(1);
    expect(state.snapshot.requests[0]?.message).toBe(message);
    expect(state.snapshot.requests[0]?.outcome).toEqual({ status: 'answered', answer: ANSWER });
    expect(state.pending).toBeNull();
  }
  expect(desktop.calls()).toBe(2);
  // Complete the second graceful Quit in the journey so a shutdown failure is
  // attributed to this recovery step, before the shared fixture's final cleanup.
  await test.step('Quit reopened desktop after exact A/B recovery', () => desktop.stop());
});

test('conversations: 64 pending entries survive rejected 65th draft and restart', async ({ desktop }) => {
  const agent = await openAgent({ dataDirectory: desktop.directory, provider: providerFromEnvironment({}) });
  const entries = [];
  let last: string;
  try {
    const root = (await agent.snapshot()).conversationId;
    entries.push(SubmissionSchema.parse({ schemaVersion: 1, conversationId: root, requestId: randomUUID(), message: 'Pending 0' }));
    for (let i = 1; i < 64; i++) {
      const conversation = await agent.createConversation(randomUUID());
      entries.push(SubmissionSchema.parse({ schemaVersion: 1, conversationId: conversation.conversationId, requestId: randomUUID(), message: `Pending ${i}` }));
    }
    last = (await agent.createConversation(randomUUID())).conversationId;
  } finally { await agent.close(); }
  const journal = JSON.stringify(PendingJournalSchema.parse({ schemaVersion: 2, submissions: entries }));
  await writeFile(join(desktop.directory, 'desktop-pending.json'), journal, { mode: 0o600 });
  await writeFile(join(desktop.directory, 'desktop-selection.json'), JSON.stringify({ schemaVersion: 1, conversationId: last! }), { mode: 0o600 });
  let { page } = await desktop.launch();
  await expect(page.getByLabel('Conversation ID')).toHaveText(last!);
  await page.getByRole('textbox', editorName).fill('65th editable unsent draft');
  await page.getByRole('textbox', editorName).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Pending journal full (64 conversations). Message was not sent or saved');
  await expect(page.locator('.connection[role=status]')).not.toContainText('Admission unknown');
  await expect(page.getByRole('textbox', editorName)).not.toHaveAttribute('readonly');
  await expect(page.getByRole('textbox', editorName)).toHaveValue('65th editable unsent draft');
  await page.getByRole('textbox', editorName).fill('Still editable');
  const rejected = await page.evaluate(id => window.wivyn.submitMessage({ schemaVersion: 1, conversationId: id as any, requestId: crypto.randomUUID() as any, message: 'Direct capacity check' }), last!);
  expect(rejected).toEqual({ schemaVersion: 1, code: 'pending_journal_full', admission: 'not_attempted', persisted: false });
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(journal);
  expect(desktop.calls()).toBe(0);
  await desktop.stop();
  ({ page } = await desktop.launch());
  for (const input of entries) {
    const state = await page.evaluate(id => window.wivyn.getConversation(id), input.conversationId);
    expect(state.pending).toEqual(input);
    expect(state.snapshot.requests).toEqual([]);
  }
  expect(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')).toBe(journal);
  const unsent = await page.evaluate(id => window.wivyn.getConversation(id), last!);
  expect(unsent.pending).toBeNull();
  expect(unsent.snapshot.requests).toEqual([]);
  await page.evaluate(id => window.wivyn.selectConversation(id), entries[0]!.conversationId);
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(page.getByRole('textbox', editorName)).toHaveValue(entries[0]!.message);
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  const recovered = await page.evaluate(id => window.wivyn.getConversation(id), entries[0]!.conversationId);
  expect(recovered.snapshot.requests).toHaveLength(1);
  expect(recovered.snapshot.requests[0]?.requestId).toBe(entries[0]!.requestId);
  const remaining = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8')));
  expect(remaining.submissions).toEqual(entries.slice(1));
  expect(desktop.calls()).toBe(1);
});

test('conversations: corrupt selection warns, preserves the file and allows durable history', async ({ desktop }) => {
  const legacy = await desktop.seedLegacy();
  const path = join(desktop.directory, 'desktop-selection.json');
  await writeFile(path, '{corrupt preference', { mode: 0o600 });
  let { page } = await desktop.launch({ keyless: true });
  await expect(page.getByLabel('Conversation ID')).toHaveText(legacy.conversationId);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  await expect(page.getByRole('alert')).toContainText('Selection preference unavailable');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page.getByLabel('Conversation ID')).not.toHaveText(legacy.conversationId);
  const second = (await page.getByLabel('Conversation ID').textContent())!;
  await expect.poll(async () => (await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(second);
  expect(await readFile(path, 'utf8')).toBe('{corrupt preference');
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(legacy.conversationId);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  await expect(page.getByRole('alert')).toContainText('Selection preference unavailable');
  expect(await readFile(path, 'utf8')).toBe('{corrupt preference');
});


test('conversations: concurrent journal writes retain both inputs and same-conversation conflicts', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  const a = (await page.getByLabel('Conversation ID').textContent())!;
  const b = (await page.evaluate(() => window.wivyn.createConversation(crypto.randomUUID()))).conversationId;
  const inputs = [a, b].map((conversationId, i) => SubmissionSchema.parse({ schemaVersion: 1, conversationId, requestId: randomUUID(), message: `  Concurrent ${i}  ` }));
  const outcomes = await page.evaluate(async inputs => Promise.all(inputs.map(async input => {
    try { await window.wivyn.submitMessage(input); return 'accepted'; } catch { return 'ambiguous'; }
  })), inputs);
  expect(outcomes).toEqual(['ambiguous', 'ambiguous']);
  const path = join(desktop.directory, 'desktop-pending.json');
  const journal = PendingJournalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  expect(journal.submissions).toHaveLength(2);
  for (const input of inputs) expect(journal.submissions.find(item => item.conversationId === input.conversationId)).toEqual(input);
  const rejected = await page.evaluate(async input => {
    try { await window.wivyn.submitMessage({ ...input, requestId: crypto.randomUUID() as any, message: 'Cannot replace original' }); return false; }
    catch { return true; }
  }, inputs[0]!);
  expect(rejected).toBe(true);
  expect(PendingJournalSchema.parse(JSON.parse(await readFile(path, 'utf8')))).toEqual(journal);
  await desktop.stop();
  ({ page } = await desktop.launch());
  await page.evaluate(async inputs => { await Promise.all(inputs.map(input => window.wivyn.submitMessage(input))); }, inputs);
  for (const input of inputs) await expect.poll(async () => {
    const state = await page.evaluate(id => window.wivyn.getConversation(id), input.conversationId);
    expect(state.snapshot.requests).toHaveLength(1);
    expect(state.snapshot.requests[0]?.requestId).toBe(input.requestId);
    expect(state.snapshot.requests[0]?.message).toBe(input.message);
    return state.snapshot.requests[0]?.outcome.status;
  }).toBe('answered');
  expect(PendingJournalSchema.parse(JSON.parse(await readFile(path, 'utf8'))).submissions).toEqual([]);
  expect(desktop.calls()).toBe(2);
});

test('conversations: filesystem write failure is uncertain and cannot overwrite retained journal', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  const a = (await page.getByLabel('Conversation ID').textContent())!;
  const first = SubmissionSchema.parse({ schemaVersion: 1, conversationId: a, requestId: randomUUID(), message: 'Retained before disk failure' });
  await page.evaluate(async input => { await window.wivyn.submitMessage(input).catch(() => {}); }, first);
  const path = join(desktop.directory, 'desktop-pending.json');
  const original = await readFile(path, 'utf8');
  const b = (await page.evaluate(() => window.wivyn.createConversation(crypto.randomUUID()))).conversationId;
  await mkdir(path + '.tmp'); // Force an actual write error, without changing the committed journal.
  const result = await page.evaluate(async id => {
    try { return await window.wivyn.submitMessage({ schemaVersion: 1, conversationId: id, requestId: crypto.randomUUID() as any, message: 'Uncertain filesystem request' }); }
    catch { return 'uncertain'; }
  }, b);
  expect(result).toBe('uncertain');
  expect(await readFile(path, 'utf8')).toBe(original);
  expect(await page.evaluate(async id => { try { await window.wivyn.getConversation(id); return 'readable'; } catch { return 'closed'; } }, a)).toBe('closed');
  expect(desktop.calls()).toBe(0);
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  expect((await page.evaluate(id => window.wivyn.getConversation(id), a)).pending).toEqual(first);
  expect(await readFile(path, 'utf8')).toBe(original);
});
