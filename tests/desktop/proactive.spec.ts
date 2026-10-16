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


test('Mounted manual admission refusal unlocks retained draft for fresh review after authoritative absence', async ({ desktop }) => {
  const { page } = await desktop.launch({ execution: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  const draft = page.getByRole('textbox', { name: 'Task instructions', exact: true });
  await draft.fill('Synthetic stale Web review');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toContainText('Web');
  await page.evaluate(() => window.wivyn.execution.revokeWeb());
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Engine did not accept this task');
  expect(await page.evaluate(async () => window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId }))).toMatchObject({ items: [] });
  await page.getByRole('button', { name: 'Cancel review', exact: true }).click();
  await expect(draft).toBeEditable();
  await expect(draft).toHaveValue('Synthetic stale Web review');
  await draft.fill('Synthetic fresh safe review');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toContainText('Tools: None');
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.map(t => t.status))).toEqual(['completed']);
  expect(desktop.calls()).toBe(1);
  await desktop.capture('manual-refusal-fresh-review');
});

test('Mounted real committed task ACK loss retains immutable identity across panel remount and same-ID retry executes once', async ({ desktop }) => {
  const { page } = await desktop.launch({ fault: 'task-lost-ack' });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByLabel('Task instructions', { exact: true }).fill('Synthetic unknown ACK identity');
  await page.getByRole('button', { name: 'Review task', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Reply unavailable');
  await expect(page.getByRole('button', { name: 'Cancel review', exact: true })).toBeDisabled();
  const tasks = await page.evaluate(async () => window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId }));
  expect(tasks.items).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Review a new task attempt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Review a new task attempt', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Resolve the retained task admission');
  await expect(page.getByRole('button', { name: 'Cancel review', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel review', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Confirm and create task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Confirm task allowance' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.tasks({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId })).items.map(t => [t.taskId, t.status]))).toEqual([[tasks.items[0]!.taskId, 'completed']]);
  expect(desktop.calls()).toBe(1);
  await desktop.capture('manual-unknown-ack-same-identity');
});

test('Cross-conversation archived attention opens exact task outside first page; simulated notification recreates Renderer on same Engine', async ({ desktop }) => {
  test.setTimeout(90_000);
  let { app, page } = await desktop.launch({ execution: true, resident: true, notifications: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const source = await page.evaluate(async () => {
    const a = (await window.wivyn.getConversation()).snapshot.conversationId;
    const b = crypto.randomUUID(); await window.wivyn.createConversation(b);
    await window.wivyn.selectConversation(a);
    return { a, b };
  });
  // Fill the first page with real committed native work, leaving the destination on a later page.
  for (let i = 0; i < 17; i++) {
    const task = await page.evaluate(async ({ b, i }) => window.wivyn.proactive.admit({ taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: b, content: `Earlier synthetic task ${i}`, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 }, capabilities: [], retryOf: null }), { b: source.b, i });
    await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(d => d.task.status), { conversationId: source.b, taskId: task.taskId })).toBe('completed');
  }
  desktop.mode('execution');
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByLabel('Keep Wivyn running after closing the window').click();
  await expect(page.getByLabel('Keep Wivyn running after closing the window')).toBeChecked();
  await page.getByLabel('Show generic system notifications').click();
  await expect(page.getByLabel('Show generic system notifications')).toBeChecked();
  const target = await page.evaluate(async conversationId => window.wivyn.proactive.admit({ taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId, content: 'Fetch http://127.0.0.1/secret', budget: { modelRequests: 3, toolCalls: 1, durationMs: 60000 }, capabilities: await window.wivyn.proactive.capabilities(), retryOf: null }), source.b);
  const binding = { taskId: target.taskId, conversationId: source.b };
  await expect.poll(() => page.evaluate(value => window.wivyn.proactive.task(value).then(d => d.task.status), binding)).toBe('needs_attention');
  const first = await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId, limit: 16 }), source.b);
  expect(first.items.some(t => t.taskId === target.taskId)).toBe(false); expect(first.next).not.toBeNull();
  await page.evaluate(value => window.wivyn.proactive.archive({ ...value, archived: true }), binding);
  await expect.poll(() => page.evaluate(async taskId => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.some(i => i.target.kind === 'attention' && i.target.taskId === taskId), target.taskId)).toBe(true);
  await page.getByRole('button', { name: 'Inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await page.getByRole('region', { name: 'Inbox', exact: true }).getByRole('button', { name: 'Next page', exact: true }).click();
  await page.getByRole('list', { name: 'Saved updates' }).getByRole('button', { name: 'Task needs attention', exact: true }).click();
  await page.getByRole('button', { name: 'Open task needs attention', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Task details' })).toContainText('Fetch http://127.0.0.1/secret');
  await expect(page.getByRole('region', { name: 'Task details' }).getByText('Fetch http://127.0.0.1/secret', { exact: true })).toBeInViewport();
  expect((await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId).toBe(source.a);
  const before = desktop.calls();
  const pids = await app.evaluate(({ app }) => app.getAppMetrics().filter(p => p.name === 'Wivyn Engine').map(p => p.pid));
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __wivynNotifications: unknown[] }).__wivynNotifications.length)).toBeGreaterThan(0);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.destroy());
  const next = app.waitForEvent('window');
  // Synthetic OS click goes through the real notification adapter, private saved-ID lookup and Main navigation.
  await app.evaluate(() => (globalThis as unknown as { __wivynNotifications: { emit(name: string): void }[] }).__wivynNotifications.at(-1)!.emit('click'));
  page = await next;
  await expect(page.getByRole('heading', { name: 'Wivyn', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Task details' })).toContainText('Fetch http://127.0.0.1/secret');
  await expect(page.getByRole('region', { name: 'Task details' }).getByText('Fetch http://127.0.0.1/secret', { exact: true })).toBeInViewport();
  expect(await app.evaluate(({ app }) => app.getAppMetrics().filter(p => p.name === 'Wivyn Engine').map(p => p.pid))).toEqual(pids);
  expect(await page.evaluate(value => window.wivyn.proactive.task(value).then(d => ({ status: d.task.status, archived: d.archived, closed: d.attentionClosedAt })), binding)).toEqual({ status: 'needs_attention', archived: true, closed: null });
  expect(desktop.calls()).toBe(before);
  await desktop.capture('attention-archived-cross-conversation-notification');
});
