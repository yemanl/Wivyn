import { captureDesign } from './design-capture.js';
import { test, expect } from './fixtures.js';
import { legacyRunNow } from './run-now-legacy.js';
import type { Page, ElectronApplication } from '@playwright/test';
const editor = (p: Page) => p.getByRole('form', { name: 'Modify routine', exact: true });
const recovery = (p: Page) => p.getByRole('region', { name: 'Recover retained routine edits', exact: true });
const current = (p: Page) => p.getByRole('region', { name: 'Inspected current saved plan', exact: true });
const review = (p: Page) => editor(p).getByRole('button', { name: 'Review modified plan', exact: true });
async function open(p: Page) {
  await p.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await p.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(p.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function observe(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const counts = { propose: 0, confirm: 0 };
    for (const [op, key] of [['routine_propose', 'propose'], ['routine_confirm', 'confirm']] as const) {
      const channel = `wivyn:${op}`, original = handlers.get(channel)!; ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, ...args) => { counts[key]++; return original(event, ...args); });
    }
    (globalThis as unknown as { revisionCounts: typeof counts }).revisionCounts = counts;
  });
}
const counts = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { revisionCounts: { propose: number; confirm: number } }).revisionCounts);

test('native Pause conflict retains edits through inspect/cancel/adopt, fresh separate confirmation, exact requested task and complete keyless restart', async ({ desktop }) => {
  desktop.mode('execution'); let { app, page } = await desktop.launch({ execution: true });
  const setup = await page.evaluate(async () => {
    await window.wivyn.automaticMemory.setEnabled(false);
    const a = (await window.wivyn.getConversation()).snapshot.conversationId;
    const b = (await window.wivyn.createConversation(crypto.randomUUID())).conversationId;
    const capabilities = (await window.wivyn.proactive.capabilities()).filter(c => c.label === 'Web research');
    const p = await window.wivyn.proactive.propose({ conversationId: b, routineId: crypto.randomUUID(), proposalId: crypto.randomUUID(), expectedRevision: 0, title: 'Saved before conflict', content: 'Earlier admitted instructions', capabilities, budget: { modelRequests: 2, toolCalls: 0, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    const r = await window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
    return { a, b, r };
  });
  // The legacy setup request's exact delivered reply is acknowledged through the
  // guarded receiver method before any later intentional request for this routine.
  const old = await legacyRunNow(page, { routineId: setup.r.routineId, revision: setup.r.revision, conversationId: setup.b });
  const setupWithOld = { ...setup, old };
  await expect.poll(() => page.evaluate(async s => (await window.wivyn.proactive.occurrence!({ conversationId: s.b, routineId: s.r.routineId, occurrenceId: s.old.occurrenceId })).occurrence.taskId, setupWithOld)).not.toBeNull();
  const earlierBinding = await page.evaluate(async s => ({ conversationId: s.b, taskId: (await window.wivyn.proactive.occurrence!({ conversationId: s.b, routineId: s.r.routineId, occurrenceId: s.old.occurrenceId })).occurrence.taskId! }), setupWithOld);
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), earlierBinding)).toBe('completed');
  await expect.poll(() => page.evaluate(s => window.wivyn.proactive.occurrence!({ conversationId: s.b, routineId: s.r.routineId, occurrenceId: s.old.occurrenceId }).then(v => v.occurrence.status), setupWithOld)).toBe('settled');
  const earlier = await page.evaluate(b => window.wivyn.proactive.task(b), earlierBinding);
  await page.getByLabel('Message', { exact: true }).fill('Ordinary A draft retained');
  const calls = desktop.calls(); await open(page); await observe(app);
  const row = page.locator(`[data-routine-id="${setup.r.routineId}"]`);
  await row.getByRole('button', { name: 'Modify plan', exact: true }).click(); await expect(review(page)).toHaveAttribute('aria-disabled', 'false');
  await editor(page).getByLabel('Title', { exact: true }).fill('Recovered edited title');
  await editor(page).getByLabel('Instructions', { exact: true }).fill('Search Web');
  await editor(page).getByLabel('IANA time zone', { exact: true }).fill('Asia/Tokyo');
  await editor(page).getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true }).fill('2099-02-02T03:04:00.000Z');
  await captureDesign(desktop, app, page, 'routine-editor-definition', editor(page).getByLabel('Instructions', { exact: true }));
  await captureDesign(desktop, app, page, 'routine-editor-allowance', editor(page).getByLabel('Duration in milliseconds', { exact: true }));
  await row.getByRole('button', { name: 'Pause', exact: true }).click(); await expect(row).toContainText('paused; revision 2');
  await review(page).focus(); await page.keyboard.press('Enter'); await expect(recovery(page)).toContainText('proposal was refused with a conflict');
  await editor(page).getByLabel('Model requests', { exact: true }).fill(' 03 ');
  await editor(page).getByLabel('Tool calls', { exact: true }).fill('');
  await editor(page).getByLabel('Duration in milliseconds', { exact: true }).fill('1e3');
  await page.getByRole('button', { name: 'Refresh routines', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh routine capabilities', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Retained edited definition — expected revision 1', exact: true })).toBeVisible();
  const inspect = recovery(page).getByRole('button', { name: 'Inspect current saved plan', exact: true });
  await inspect.focus(); await page.keyboard.press('Space');
  const cancel = recovery(page).getByRole('button', { name: 'Cancel inspection', exact: true }); await expect(cancel).toBeFocused(); await expect(cancel).toBeInViewport();
  await expect(current(page)).toContainText('Saved before conflict'); await expect(current(page)).toContainText('Earlier admitted instructions'); await expect(current(page)).toContainText(setup.b);
  await expect(current(page)).toContainText('revision 2, paused'); await expect(current(page)).toContainText('2 model requests; 0 tool executions; 123457 milliseconds');
  for (const pair of setup.r.capabilities) { await expect(current(page)).toContainText(pair.id); await expect(current(page)).toContainText(pair.label); }
  await captureDesign(desktop, app, page, 'routine-revision-inspection', current(page).getByRole('heading'));
  await page.keyboard.press('Enter'); await expect(current(page)).toHaveCount(0); await expect(inspect).toBeFocused();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Ordinary A draft retained');
  await open(page); await expect(editor(page).getByLabel('Tool calls', { exact: true })).toHaveValue(''); await expect(current(page)).toHaveCount(0);
  await inspect.click(); await expect(cancel).toBeFocused();
  const adopt = current(page).getByRole('button', { name: 'Prepare retained edits against revision 2', exact: true });
  await adopt.focus(); await page.keyboard.press('Enter'); await expect(editor(page).getByLabel('Instructions', { exact: true })).toBeFocused();
  await expect(editor(page).getByLabel('Instructions', { exact: true })).toHaveValue('Search Web'); await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Recovered edited title');
  await expect(editor(page).getByLabel('Model requests', { exact: true })).toHaveValue(' 03 '); await expect(editor(page).getByLabel('Tool calls', { exact: true })).toHaveValue(''); await expect(editor(page).getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('1e3');
  await review(page).click({ force: true }); await editor(page).evaluate(f => (f as HTMLFormElement).requestSubmit());
  expect(await counts(app)).toEqual({ propose: 1, confirm: 0 }); expect(desktop.calls()).toBe(calls);
  await editor(page).getByLabel('Tool calls', { exact: true }).fill('1'); await editor(page).getByLabel('Duration in milliseconds', { exact: true }).fill('123458');
  await expect(review(page)).toHaveAttribute('aria-disabled', 'false'); await review(page).focus(); await page.keyboard.press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirm this exact plan', exact: true }); await expect(confirm).toBeFocused();
  const preview = await page.evaluate(async routineId => { const p = (await window.wivyn.proactive.pendingProposals({ limit: 32 })).items.find(p => p.routineId === routineId)!; return (await window.wivyn.proactive.proposal({ proposalId: p.proposalId })).proposal; }, setup.r.routineId);
  expect(preview).toMatchObject({ title: 'Recovered edited title', content: 'Search Web', expectedRevision: 2, capabilities: setup.r.capabilities, budget: { modelRequests: 3, toolCalls: 1, durationMs: 123458 }, schedule: { kind: 'once', zone: 'Asia/Tokyo', at: '2099-02-02T03:04:00.000Z' } });
  expect((await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), setup.r.routineId)).revision).toBe(2); expect(await counts(app)).toEqual({ propose: 2, confirm: 0 });
  await page.keyboard.press('Space'); await expect(row).toContainText('active; revision 3');
  const confirmed = await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), setup.r.routineId);
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  // Run now is routed through Main custody and completes asynchronously through real
  // Engine authorization/comparison/acknowledgement; wait for the exact receipt.
  const receipt = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(receipt).toContainText('Saved revision 3', { ignoreCase: true });
  await expect(receipt.getByRole('button', { name: 'Refresh run status', exact: true })).toBeVisible();
  const occurrenceId = (await receipt.getAttribute('data-receipt-occurrence'))!;
  const input = { conversationId: setup.b, routineId: setup.r.routineId, occurrenceId };
  await expect.poll(() => page.evaluate(i => window.wivyn.proactive.occurrence!(i).then(v => v.occurrence.taskId), input)).not.toBeNull();
  const occurrence = await page.evaluate(i => window.wivyn.proactive.occurrence!(i).then(v => v.occurrence), input);
  const binding = { conversationId: setup.b, taskId: occurrence.taskId! };
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  const task = await page.evaluate(b => window.wivyn.proactive.task(b), binding);
  expect(task.execution).toMatchObject({ limit: preview.budget, modelRequests: 2, toolCalls: 1 });
  const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), task.resultId!);
  expect(result).toMatchObject({ taskId: binding.taskId, conversationId: setup.b, occurrenceId, routineId: confirmed.routineId }); expect(result.answer).toContain('SYNTHETIC_WEB_FACT_73');
  await receipt.getByRole('button', { name: 'Refresh run status', exact: true }).click();
  await captureDesign(desktop, app, page, 'requested-run-receipt', receipt.getByRole('button', { name: 'Refresh run status', exact: true }));
  await receipt.getByRole('button', { name: 'Open requested run task', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Task details', exact: true })).toContainText(binding.taskId);
  await expect(page.getByRole('region', { name: 'Scrollable committed answer', exact: true })).toContainText('SYNTHETIC_WEB_FACT_73');
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(setup.a);
  expect(await page.evaluate(b => window.wivyn.proactive.task(b), earlierBinding)).toEqual(earlier);
  await expect.poll(() => page.evaluate(i => window.wivyn.proactive.occurrence!(i).then(v => v.occurrence.status), input)).toBe('settled');
  const finalOccurrence = await page.evaluate(i => window.wivyn.proactive.occurrence!(i).then(v => v.occurrence), input);
  const sends = desktop.calls(); expect(sends - calls).toBe(2);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true, execution: true }));
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), confirmed.routineId)).toEqual(confirmed);
  expect(await page.evaluate(b => window.wivyn.proactive.task(b), binding)).toEqual(task); expect(await page.evaluate(b => window.wivyn.proactive.task(b), earlierBinding)).toEqual(earlier);
  expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), result.resultId)).toEqual(result);
  expect(await page.evaluate(i => window.wivyn.proactive.occurrence!(i).then(v => v.occurrence), input)).toEqual(finalOccurrence);
  await open(page); await page.locator(`[data-occurrence-open="${occurrenceId}"]`).click(); await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', result.resultId);
  expect(desktop.calls()).toBe(sends); await desktop.capture('routine-revision-native-keyless-restart');
});

test('actual conflict inspection/cancellation/adoption uses visible keyboard controls across compact themes/media and conflicts again', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const r = await page.evaluate(async () => {
    const conversationId = (await window.wivyn.getConversation()).snapshot.conversationId;
    const p = await window.wivyn.proactive.propose({ conversationId, routineId: crypto.randomUUID(), proposalId: crypto.randomUUID(), expectedRevision: 0, title: '<Saved keyboard title>', content: '<Saved keyboard instructions>', capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-01-01T00:00:00.000Z' } });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
  });
  await open(page); const row = page.locator(`[data-routine-id="${r.routineId}"]`); await row.getByRole('button', { name: 'Modify plan', exact: true }).click();
  await editor(page).getByLabel('Instructions', { exact: true }).fill('Keyboard retained content');
  await row.getByRole('button', { name: 'Pause', exact: true }).click(); await expect(row).toContainText('revision 2');
  await review(page).click(); await expect(recovery(page)).toContainText('proposal was refused with a conflict'); await editor(page).getByLabel('Tool calls', { exact: true }).fill('');
  await observe(app);
  const inspect = recovery(page).getByRole('button', { name: 'Inspect current saved plan', exact: true });
  for (const size of [[760, 560], [900, 700]] as const) for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ BrowserWindow, nativeTheme }, { size, theme }) => { BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]); nativeTheme.themeSource = theme; }, { size: [...size] as [number, number], theme });
    await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
    await inspect.scrollIntoViewIfNeeded(); await inspect.focus(); await page.keyboard.press('Enter');
    const cancel = recovery(page).getByRole('button', { name: 'Cancel inspection', exact: true }); await expect(cancel).toBeFocused(); await expect(cancel).toBeInViewport();
    expect(await cancel.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
    await expect(current(page)).toContainText('<Saved keyboard instructions>'); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.keyboard.press('Space'); await expect(inspect).toBeFocused(); await expect(inspect).toBeInViewport(); await expect(editor(page).getByLabel('Tool calls', { exact: true })).toHaveValue('');
  }
  expect(await counts(app)).toEqual({ propose: 0, confirm: 0 }); expect(desktop.calls()).toBe(0);
  await inspect.click(); const adopt = current(page).getByRole('button', { name: 'Prepare retained edits against revision 2', exact: true }); await adopt.focus(); await page.keyboard.press('Space');
  await expect(editor(page).getByLabel('Instructions', { exact: true })).toBeFocused(); await expect(editor(page).getByLabel('Instructions', { exact: true })).toBeInViewport();
  await editor(page).getByLabel('Tool calls', { exact: true }).fill('0');
  // Lifecycle changes after adoption still conflict; the renderer cannot silently rebase.
  await row.getByRole('button', { name: 'Resume', exact: true }).click(); await expect(row).toContainText('revision 3');
  await review(page).click(); await expect(recovery(page)).toContainText('expected revision 2'); await inspect.click();
  await expect(current(page).getByRole('button', { name: 'Prepare retained edits against revision 3', exact: true })).toBeVisible();
  expect(await counts(app)).toEqual({ propose: 1, confirm: 0 }); expect(desktop.calls()).toBe(0);
  const retained = await editor(page).evaluate(form => Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')).map(el => ({ id: el.id, type: el.type, value: el.value, checked: el instanceof HTMLInputElement ? el.checked : null })));
  const targetRevision = page.getByRole('heading', { name: 'Retained edited definition — expected revision 2', exact: true }); await expect(targetRevision).toBeVisible();
  const { readFile } = await import('node:fs/promises'), { join } = await import('node:path'); process.kill(Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')), 'SIGTERM');
  await expect(inspect).toBeDisabled(); await expect(current(page)).toHaveCount(0);
  await expect(recovery(page).getByRole('button', { name: 'Prepare retained edits against revision 3', exact: true })).toHaveCount(0);
  // A disappeared adoption action cannot receive keyboard/pointer activation.
  await inspect.dispatchEvent('click'); await inspect.dispatchEvent('keydown', { key: 'Enter' });
  expect(await editor(page).evaluate(form => Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')).map(el => ({ id: el.id, type: el.type, value: el.value, checked: el instanceof HTMLInputElement ? el.checked : null })))).toEqual(retained);
  await expect(targetRevision).toHaveCount(1); await expect(editor(page).getByLabel('Instructions', { exact: true })).toHaveValue('Keyboard retained content');
  expect(await counts(app)).toEqual({ propose: 1, confirm: 0 }); expect(desktop.calls()).toBe(0);
  await desktop.capture('routine-revision-keyboard-disconnected');
});
