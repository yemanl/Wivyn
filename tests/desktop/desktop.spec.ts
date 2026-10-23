import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect, ANSWER } from './fixtures.js';
import { PendingJournalSchema } from '@wivyn/contracts';

test('real Electron: keyless history, narrow bridge, sandbox and denied boundaries', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  await expect(page.locator('.connection[role=status]')).toContainText('Model not configured');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => ({ node: typeof (globalThis as any).require, process: typeof (globalThis as any).process, bridge: Object.keys(window.wivyn).sort(), origin: location.href }))).toEqual({ node: 'undefined', process: 'undefined', bridge: ['automaticMemory', 'capabilities', 'createConversation', 'desktopStatus', 'execution', 'getConversation', 'getHealth', 'listConversations', 'memory', 'pins', 'proactive', 'selectConversation', 'submitMessage', 'updateConversation'], origin: 'wivyn://app/index.html' });
  expect(await page.evaluate(() => Object.keys(window.wivyn.pins).sort())).toEqual(['read', 'reorder', 'set']);
  expect(await page.evaluate(() => Object.keys(window.wivyn.proactive).sort())).toEqual(['admit', 'archive', 'capabilities', 'closeAttention', 'confirm', 'confirmations', 'decideInbox', 'end', 'inbox', 'inboxFiltered', 'inboxItem', 'occurrence', 'occurrences', 'pause', 'pendingProposals', 'proposal', 'propose', 'reference', 'resident', 'result', 'resume', 'routine', 'routines', 'routinesFiltered', 'runNow', 'runNowRequests', 'setResident', 'task', 'tasks']);
  // Receiver-side retirement of an exact legacy Run now reply is a narrow allowlisted
  // method on the custody client only; there is no second top-level bridge route.
  expect(await page.evaluate(() => Object.keys(window.wivyn.proactive.runNowRequests!).sort())).toEqual(['acknowledge', 'capture', 'legacyAck', 'read', 'reconcile', 'release', 'retry', 'summaries']);
  expect(await page.evaluate(() => (window.wivyn.proactive as unknown as Record<string, unknown>).legacyAck)).toBeUndefined();
  expect(await page.evaluate(async () => {
    const legacyAck = window.wivyn.proactive.runNowRequests!.legacyAck as unknown as (...args: unknown[]) => Promise<unknown>;
    const valid = { conversationId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, requestId: crypto.randomUUID(), occurrenceId: crypto.randomUUID() };
    const attempts = [[], [valid, valid], ['not-an-input'], [{ ...valid, expectedRevision: -1 }]];
    return Promise.all(attempts.map(args => legacyAck(...args).then(() => 'accepted', () => 'rejected')));
  })).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
  expect(await page.evaluate(() => Object.keys(window.wivyn.proactive.confirmations!).sort())).toEqual(['acknowledge', 'read', 'reconcile', 'release', 'retry', 'summaries']);
  expect(await page.evaluate(async () => {
    const read = window.wivyn.capabilities.readSkill as unknown as (...args: unknown[]) => Promise<unknown>;
    const attempts = [[], ['../arbitrary'], ['a'.repeat(64), true], ['中'.repeat(4096)]];
    return Promise.all(attempts.map(args => read(...args).then(() => 'accepted', () => 'rejected')));
  })).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);

  expect(await app.evaluate(({ BrowserWindow }) => {
    const prefs = (BrowserWindow.getAllWindows()[0]!.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }).getLastWebPreferences();
    return { nodeIntegration: prefs.nodeIntegration, contextIsolation: prefs.contextIsolation, sandbox: prefs.sandbox };
  })).toEqual({ nodeIntegration: false, contextIsolation: true, sandbox: true });
  expect(await page.evaluate(async () => { try { await fetch('http://127.0.0.1:4318/health'); return true; } catch { return false; } })).toBe(false);
  expect(await page.evaluate(() => window.open('https://example.com'))).toBeNull();
  expect(await page.evaluate(async () => { try { await window.wivyn.submitMessage({ unexpected: true } as any); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await page.evaluate(async () => {
    try { await window.wivyn.getConversation(crypto.randomUUID()); return 'accepted'; }
    catch (error) { return String(error).includes('unknown_conversation') ? 'unknown_conversation' : 'wrong_error'; }
  })).toBe('unknown_conversation');
  expect(await page.evaluate(async () => {
    try { await window.wivyn.selectConversation(crypto.randomUUID()); return 'accepted'; } catch { return 'rejected'; }
  })).toBe('rejected');
  expect(await page.evaluate(async () => {
    try { await window.wivyn.updateConversation({ action: 'rename', conversationId: crypto.randomUUID(), title: ' ', extra: true } as any); return 'accepted'; } catch { return 'rejected'; }
  })).toBe('rejected');
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    const result = { rejected: false };
    wc.emit('will-navigate', { preventDefault() { result.rejected = true; } } as any, 'https://example.com');
    if (!result.rejected) throw new Error('Navigation not denied');
  });
  expect(await page.evaluate(() => new Promise<number>(resolve => navigator.geolocation.getCurrentPosition(() => resolve(0), error => resolve(error.code))))).toBe(1);
  const extraWindow = app.waitForEvent('window');
  await app.evaluate(async ({ BrowserWindow }) => {
    const current = BrowserWindow.getAllWindows()[0]!;
    const prefs = (current.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences }).getLastWebPreferences();
    const extra = new BrowserWindow({ show: false, webPreferences: { preload: prefs.preload!, sandbox: true, contextIsolation: true, nodeIntegration: false, session: current.webContents.session } });
    await extra.loadURL('wivyn://app/index.html');
  });
  const untrusted = await extraWindow;
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.getHealth(); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.pins.read(); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.capabilities.readSkill('a'.repeat(64)); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.proactive.routinesFiltered({}); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  expect(await untrusted.evaluate(async () => { try { await window.wivyn.proactive.inboxFiltered({}); return 'accepted'; } catch { return 'rejected'; } })).toBe('rejected');
  await untrusted.close();
  await desktop.capture('keyless');
  expect(desktop.calls()).toBe(0);
});

test('real Harness answer survives full Electron + Engine quit and keyless reopen', async ({ desktop }) => {
  let { page } = await desktop.launch();
  const id = await page.getByLabel('Conversation ID').textContent();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Synthetic desktop durability diagnostic.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText(ANSWER);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
  expect(desktop.calls()).toBe(1);
  await desktop.stop('window');
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByLabel('Conversation ID')).toHaveText(id!);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  await desktop.capture('answered-recovered');
  expect(desktop.calls()).toBe(1);
});

test('lost ACK after durable admission: retained ID, restart reconciliation and same-ID retry', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'lost-ack' });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('  Synthetic lost acknowledgement.  ');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Synthetic lost acknowledgement.');
  await expect(page.getByRole('heading', { name: 'Checking your message', exact: true })).toBeVisible();
  await desktop.capture('ambiguous-admitted');
  const original = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'))).submissions[0]!;
  expect(desktop.calls()).toBe(1);
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  expect(await page.evaluate(async input => {
    const admitted = await window.wivyn.submitMessage(input);
    const { snapshot } = await window.wivyn.getConversation();
    return { admitted, requests: snapshot.requests };
  }, original)).toMatchObject({ admitted: { requestId: original.requestId, durable: true }, requests: [{ requestId: original.requestId, outcome: { status: 'answered', answer: ANSWER } }] });
  expect(desktop.calls()).toBe(1);
});

test('unknown admission absent from snapshot: restore payload and retry original ID through UI', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Synthetic unadmitted request.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  await expect(page.getByRole('heading', { name: 'Checking your message', exact: true })).toBeVisible();
  await desktop.capture('ambiguous-unadmitted');
  const original = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'))).submissions[0]!;
  expect(desktop.calls()).toBe(0);
  await desktop.stop();
  ({ page } = await desktop.launch());
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(original.message);
  await desktop.capture('restored-retry');
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  const recovered = await page.evaluate(() => window.wivyn.getConversation());
  expect(recovered.snapshot.requests).toHaveLength(1);
  expect(recovered.snapshot.requests[0]?.requestId).toBe(original.requestId);
  expect(desktop.calls()).toBe(1);
});

test('provider failure is visible and disconnected Engine preserves unsent draft', async ({ desktop }) => {
  desktop.mode('fail');
  const { app, page } = await desktop.launch();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Synthetic provider failure.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('Provider failed');
  expect(await page.locator('body').textContent()).not.toContain('PRIVATE_PROVIDER_ERROR');
  await desktop.capture('failed');
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent draft after disconnect.');
  // SIGTERM is graceful on POSIX; never delete a crash ownership lock.
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8'));
  process.kill(owner, 'SIGTERM');
  await expect(page.locator('.connection[role=status]')).toContainText('Engine disconnected');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Unsent draft after disconnect.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await desktop.capture('disconnected');
  expect(await app.evaluate(({ app }) => app.getAppMetrics().some(item => item.name === 'Wivyn Engine'))).toBe(false);
});


test('pending is not an answer; interrupted real Harness work resumes after desktop quit', async ({ desktop }) => {
  desktop.mode('hold');
  let { page } = await desktop.launch();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Synthetic interrupted desktop request.');
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Shift+Enter');
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('Synthetic interrupted desktop request.\n');
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('Admitted — awaiting committed answer');
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).not.toContainText(ANSWER);
  await expect.poll(desktop.calls).toBe(1);
  await desktop.capture('pending');
  const before = await page.evaluate(() => window.wivyn.getConversation());
  await desktop.stop('signal');
  desktop.mode('answer');
  ({ page } = await desktop.launch());
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText(ANSWER);
  const after = await page.evaluate(() => window.wivyn.getConversation());
  expect(after.snapshot.conversationId).toBe(before.snapshot.conversationId);
  expect(after.snapshot.requests[0]?.requestId).toBe(before.snapshot.requests[0]?.requestId);
  expect(desktop.calls()).toBe(2);
});


test('granted tools run through real Electron private IPC while native HTTP remains unavailable', async ({ desktop }) => {
  desktop.mode('tools');
  let { page } = await desktop.launch({ workspace: true });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Read report.txt from the authorized synthetic workspace.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('SYNTHETIC_WORKSPACE_FACT_42');
  expect(desktop.calls()).toBe(2);
  const before = await page.evaluate(() => window.wivyn.getConversation());
  // This is a native no-Origin caller, outside the renderer's CSP.
  for (const path of ['/conversation', '/messages']) {
    let connected = false;
    try { await fetch(`http://127.0.0.1:4318${path}`, { method: path === '/messages' ? 'POST' : 'GET', signal: AbortSignal.timeout(1000) }); connected = true; } catch {}
    expect(connected).toBe(false);
  }
  await desktop.stop();
  ({ page } = await desktop.launch({ keyless: true }));
  await expect(page.getByRole('list', { name: 'Conversation history' }).getByRole('listitem')).toContainText('SYNTHETIC_WORKSPACE_FACT_42');
  const after = await page.evaluate(() => window.wivyn.getConversation());
  expect(after.snapshot.requests).toEqual(before.snapshot.requests);
  expect(desktop.calls()).toBe(2);
});
