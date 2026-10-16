import { test, expect, ANSWER } from './fixtures.js';

async function propose(page: import('@playwright/test').Page, delay = 5000) {
  const at = new Date(Date.now() + delay).toISOString();
  await page.getByLabel('Message', { exact: true }).fill(`Propose routine at ${at}`);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 16 }).then(p => p.items.length))).toBe(1);
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('Synthetic scheduled plan');
  return at;
}

test('Mounted chat proposal, exact confirmation, scheduled native task, durable Inbox ID lookup, read/hide and explicit journaled follow-up', async ({ desktop }) => {
  desktop.mode('routines');
  let { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await propose(page, 8000);
  await desktop.capture('routine-exact-private-preview');
  const proposal = await page.evaluate(async () => { const p = await window.wivyn.proactive.pendingProposals({ limit: 16 }); return window.wivyn.proactive.proposal({ proposalId: p.items[0]!.proposalId }); });
  await expect(page.evaluate(p => window.wivyn.proactive.confirm({ proposalId: p.proposalId, expectedRevision: p.expectedRevision + 1, digest: p.digest }), proposal.proposal)).rejects.toThrow();
  await page.getByRole('button', { name: 'Confirm this exact plan' }).click();
  await page.getByRole('button', { name: 'Inbox', exact: true }).click();
  await expect(async () => {
    await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true })).toBeVisible();
  }).toPass({ timeout: 20000 });
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).click();
  await expect(page.getByLabel('Committed result')).toContainText(ANSWER);
  await page.getByRole('button', { name: 'Mark read', exact: true }).click();
  await page.getByRole('button', { name: 'Hide update', exact: true }).click();
  const itemId = await page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: true, limit: 32 })).items[0]!.itemId);
  await desktop.capture('routine-result-persistent-inbox');
  await desktop.stop();
  ({ page } = await desktop.launch());
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  expect(await page.evaluate(id => window.wivyn.proactive.inboxItem({ itemId: id }), itemId)).toMatchObject({ read: true, hidden: true });
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByLabel('Show hidden updates').check();
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task result', exact: true }).click();
  const before = desktop.calls();
  await page.getByRole('button', { name: 'Use result in a new request', exact: true }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue(/Quoted background result/);
  expect(desktop.calls()).toBe(before);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.wivyn.getConversation().then(r => r.snapshot.requests.length))).toBe(2);
  expect(await page.evaluate(() => window.wivyn.memory.list())).toEqual([]);
  await desktop.capture('result-reference-new-chat-draft');
});

test('Unconfirmed scheduled proposal never executes; window recreation retains the original preview/digest/expiry', async ({ desktop }) => {
  desktop.mode('routines');
  let { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await propose(page, 1000);
  const original = await page.evaluate(async () => { const p = await window.wivyn.proactive.pendingProposals({ limit: 16 }); return window.wivyn.proactive.proposal({ proposalId: p.items[0]!.proposalId }); });
  await desktop.stop();
  ({ page } = await desktop.launch());
  const recovered = await page.evaluate(id => window.wivyn.proactive.proposal({ proposalId: id }), original.proposal.proposalId);
  expect(recovered).toEqual(original);
  const id = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), id)).items).toEqual([]);
});

test('Resident close retains one real Engine and durable delivery; OS tray is a simulated adapter in this isolated journey', async ({ desktop }) => {
  desktop.mode('routines');
  let { app, page } = await desktop.launch({ resident: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await propose(page, 6000);
  await page.getByRole('button', { name: 'Confirm this exact plan' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Keep Wivyn running after closing the window').click();
  await expect(page.getByLabel('Keep Wivyn running after closing the window')).toBeChecked();
  await expect(page.getByRole('region', { name: 'Desktop background settings' })).toContainText('Tray: tray');
  const enginePid = await app.evaluate(({ app }) => app.getAppMetrics().filter(p => p.name === 'Wivyn Engine').map(p => p.pid));
  expect(enginePid).toHaveLength(1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.destroy());
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
  await app.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 8000)));
  const nextWindow = app.waitForEvent('window');
  await app.evaluate(({ app }) => app.emit('activate'));
  page = await nextWindow;
  await expect(page.getByRole('heading', { name: 'Wivyn', exact: true, level: 1 })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.some(i => i.target.kind === 'result'))).toBe(true);
  expect(await app.evaluate(({ app }) => app.getAppMetrics().filter(p => p.name === 'Wivyn Engine').map(p => p.pid))).toEqual(enginePid);
  await desktop.capture('resident-same-engine-delivery');
  await desktop.stop();
  ({ page } = await desktop.launch({ resident: true }));
  expect((await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).items.some(i => i.target.kind === 'result')).toBe(true);
});

test('Mounted pending definition revision, fresh confirmation, pause/resume/end and editor draft survive panel navigation', async ({ desktop }) => {
  desktop.mode('routines');
  const { page } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await propose(page, 3_600_000);
  await page.getByRole('button', { name: 'Revise proposed plan: Synthetic scheduled plan' }).click();
  const editor = page.getByRole('form', { name: 'Modify routine' });
  await editor.getByLabel('Title', { exact: true }).fill('Owner revised plan');
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Owner revised plan');
  await editor.getByRole('button', { name: 'Review modified plan', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('Owner revised plan');
  await page.getByRole('button', { name: 'Confirm this exact plan' }).click();
  const routines = page.getByRole('list', { name: 'Confirmed routines' });
  await expect(routines).toContainText('active; revision 1');
  await routines.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(routines).toContainText('paused; revision 2');
  await routines.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(routines).toContainText('active; revision 3');
  await routines.getByRole('button', { name: 'End plan', exact: true }).click();
  await expect(routines).toContainText('ended; revision 4');
  expect(desktop.calls()).toBe(2);
  await desktop.capture('routine-owner-revision-lifecycle');
});
