import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Routine } from '@wivyn/contracts';
import { test, expect } from './fixtures.js';

const center = (page: Page) => page.getByRole('region', { name: 'Routines', exact: true });
const active = (page: Page) => center(page).getByRole('checkbox', { name: 'Show only active routines', exact: true });
const rows = (page: Page) => center(page).getByRole('list', { name: 'Confirmed routines', exact: true }).locator(':scope > li');
const more = (page: Page) => center(page).getByRole('button', { name: 'Load more routines', exact: true });
const refresh = (page: Page) => center(page).getByRole('button', { name: 'Refresh routines', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true });
async function settled(page: Page) {
  await expect(refresh(page)).toHaveAttribute('aria-disabled', 'false');
  await expect(center(page).getByText('Loading routine page…', { exact: true })).toHaveCount(0);
}
async function open(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click(); await settled(page);
}
async function seed(page: Page, ended = 32) {
  return page.evaluate(async ended => {
    const conversationId = (await window.wivyn.getConversation()).snapshot.conversationId;
    const saved: import('@wivyn/contracts').Routine[] = [];
    for (let i = 0; i < ended + 2; i++) {
      const proposal = await window.wivyn.proactive.propose({ proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, conversationId,
        title: `Retained plan ${i}`, content: `Saved future instructions ${i}`, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 },
        schedule: { kind: 'once', zone: 'UTC', at: '2099-10-17T00:00:00.000Z' } });
      let r = await window.wivyn.proactive.confirm({ proposalId: proposal.proposalId, digest: proposal.digest, expectedRevision: 0 });
      if (i < ended) r = await window.wivyn.proactive.end({ routineId: r.routineId, expectedRevision: r.revision, requestId: crypto.randomUUID() });
      else if (i === ended) r = await window.wivyn.proactive.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: crypto.randomUUID() });
      saved.push(r);
    }
    return saved;
  }, ended);
}
async function counters(page: Page) {
  return page.evaluate(async () => {
    const conversationId = (await window.wivyn.getConversation()).snapshot.conversationId;
    return (await window.wivyn.proactive.tasks({ conversationId, limit: 32 })).items.map(t => [t.taskId, t.status]);
  });
}
async function expectIds(page: Page, routines: Pick<Routine, 'routineId'>[]) { expect(await rows(page).evaluateAll(elements => elements.map(e => e.getAttribute('data-routine-id')))).toEqual(routines.map(r => r.routineId)); }

test('Active routines traverse a 32-ended prefix through explicit empty pages and retain real catalog order/UUIDs', async ({ desktop }) => {
  const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const saved = await seed(page), calls = desktop.calls(), tasks = await counters(page);
  await open(page); await expect(active(page)).not.toBeChecked(); await expect(rows(page)).toHaveCount(16); await expectIds(page, saved.slice(0, 16));
  await active(page).focus(); await page.keyboard.press('Space'); await settled(page); await expect(active(page)).toBeFocused(); await expect(rows(page)).toHaveCount(0);
  await expect(center(page)).toContainText('No matching routines were found on this page. Continue to the next page.'); await expect(more(page)).toBeEnabled();
  await more(page).focus(); await page.keyboard.press('Enter'); await settled(page); await expect(rows(page)).toHaveCount(0); await expect(more(page)).toBeEnabled();
  await more(page).click(); await settled(page); await expect(rows(page)).toHaveCount(1); await expectIds(page, [saved[33]!]); await expect(rows(page)).toContainText('active; revision 1');
  await active(page).uncheck(); await settled(page); await expectIds(page, saved.slice(0, 16));
  // List expectations check every retained row in order, alongside its exact UUID.
  await expect(rows(page)).toContainText(Array.from({ length: 16 }, () => 'ended; revision 2'));
  await more(page).click(); await settled(page); await expectIds(page, saved.slice(16, 32));
  await expect(rows(page)).toContainText(Array.from({ length: 16 }, () => 'ended; revision 2'));
  await more(page).click(); await settled(page); await expectIds(page, saved.slice(32));
  await expect(rows(page)).toContainText(['paused; revision 2', 'active; revision 1']);
  expect(await counters(page)).toEqual(tasks); expect(desktop.calls()).toBe(calls);
  expect(await page.evaluate(async () => {
    const call = window.wivyn.proactive.routinesFiltered;
    return Promise.all([[], [{ activeOnly: 'true' }], [{ extra: true }], [{ limit: 33 }], [{}, {}]].map(async args => { try { await Reflect.apply(call, undefined, args); return false; } catch { return true; } }));
  })).toEqual([true, true, true, true, true]);
  await desktop.capture('routine-active-empty-prefix');
});

test('Active routines preserve pending preview/editor while genuine chat confirmation and exact Pause/Resume/End refresh the current filter', async ({ desktop }) => {
  desktop.mode('routines'); const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await editor(page).fill('Propose routine at 2099-10-17T00:00:00.000Z'); await editor(page).press('Enter');
  await expect.poll(() => page.evaluate(() => window.wivyn.proactive.pendingProposals({ limit: 16 }).then(p => p.items.length))).toBe(1);
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Propose routine at');
  await open(page);
  const pending = page.getByRole('list', { name: 'Plans awaiting confirmation', exact: true });
  const original = await page.evaluate(async () => window.wivyn.proactive.proposal({ proposalId: (await window.wivyn.proactive.pendingProposals({})).items[0]!.proposalId }));
  await active(page).check(); await settled(page); await expect(pending).toContainText('Synthetic scheduled plan');
  await page.getByRole('button', { name: 'Revise proposed plan: Synthetic scheduled plan', exact: true }).click();
  const draft = page.getByRole('form', { name: 'Modify routine' }).getByRole('textbox', { name: 'Title', exact: true }); await draft.fill('Separate unsaved modification');
  await active(page).uncheck(); await settled(page); await active(page).check(); await settled(page); await expect(draft).toHaveValue('Separate unsaved modification');
  expect(await page.evaluate(proposalId => window.wivyn.proactive.proposal({ proposalId }), original.proposal.proposalId)).toEqual(original);
  await pending.getByRole('button', { name: 'Confirm this exact plan', exact: true }).click(); await settled(page); await expect(rows(page)).toHaveCount(1);
  const routineId = original.proposal.routineId; await expectIds(page, [{ routineId }]);
  await rows(page).getByRole('button', { name: 'Pause', exact: true }).focus(); await page.keyboard.press('Enter'); await settled(page); await expect(rows(page)).toHaveCount(0);
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), routineId)).toMatchObject({ routineId, status: 'paused', revision: 2 });
  await active(page).uncheck(); await settled(page); await expect(rows(page)).toContainText('paused; revision 2'); await rows(page).getByRole('button', { name: 'Resume', exact: true }).click(); await settled(page);
  await active(page).check(); await settled(page); await expect(rows(page)).toContainText('active; revision 3'); await expect(draft).toHaveValue('Separate unsaved modification');
  await rows(page).getByRole('button', { name: 'End plan', exact: true }).click(); await settled(page); await expect(rows(page)).toHaveCount(0);
  await active(page).uncheck(); await settled(page); await expect(rows(page)).toContainText('ended; revision 4');
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), routineId)).toMatchObject({ routineId, status: 'ended', revision: 4 });
  expect(desktop.calls()).toBe(2); expect(await counters(page)).toEqual([]); await desktop.capture('routine-active-real-owner-lifecycle-draft');
});

test('Saved Inbox navigation clears active-only and reveals an exact paused later-page UUID without changing chat or lifecycle', async ({ desktop }) => {
  const { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const saved = await seed(page, 16), target = saved[16]!;
  const selected = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await expect.poll(() => page.evaluate(async routineId => {
    const items: import('@wivyn/contracts').InboxItem[] = []; let cursor: string | undefined;
    do { const p: import('@wivyn/contracts').PublicPage<import('@wivyn/contracts').InboxItem> = await window.wivyn.proactive.inbox({ hidden: false, limit: 32, ...(cursor ? { cursor } : {}) }); items.push(...p.items); cursor = p.next ?? undefined; } while (cursor);
    return items.some(i => i.target.kind === 'routine' && i.target.routineId === routineId);
  }, target.routineId)).toBe(true);
  const items = await page.evaluate(async () => {
    const items: import('@wivyn/contracts').InboxItem[] = []; let cursor: string | undefined;
    do { const p: import('@wivyn/contracts').PublicPage<import('@wivyn/contracts').InboxItem> = await window.wivyn.proactive.inbox({ hidden: false, limit: 32, ...(cursor ? { cursor } : {}) }); items.push(...p.items); cursor = p.next ?? undefined; } while (cursor);
    return items;
  });
  const index = items.map((item, index) => ({ item, index })).filter(({ item: i }) => i.target.kind === 'routine' && i.target.routineId === target.routineId).at(-1)!.index; expect(index).toBeGreaterThan(15);
  const calls = desktop.calls(); await open(page); await active(page).check(); await settled(page);
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
  const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
  await expect(inbox.getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false'); await inbox.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  for (let i = 0; i < Math.floor(index / 16); i++) { await expect(inbox.getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false'); await inbox.getByRole('button', { name: 'Next page', exact: true }).click(); }
  const updates = inbox.getByRole('list', { name: 'Saved updates', exact: true }).getByRole('listitem');
  await expect(inbox.getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await updates.nth(index % 16).getByRole('button', { name: 'Routine update', exact: true }).click();
  await inbox.getByRole('button', { name: 'Open routine update', exact: true }).click(); await settled(page);
  await expect(active(page)).not.toBeChecked(); await expect(rows(page)).toHaveCount(1); await expectIds(page, [target]);
  await expect(rows(page).getByRole('heading', { name: target.title, exact: true })).toBeInViewport(); await expect(rows(page)).toContainText(`paused; revision ${target.revision}`);
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), target.routineId)).toEqual(target);
  expect((await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId).toBe(selected); expect(desktop.calls()).toBe(calls); expect(await counters(page)).toEqual([]);
  await desktop.capture('routine-active-inbox-exact-paused-target');
});

test('Active routines fully quit/reopen keyless with persisted UUID/revision/status and unchecked panel-only filter', async ({ desktop }) => {
  let { page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false)); const saved = await seed(page);
  await open(page); await active(page).check(); await settled(page); await more(page).click(); await settled(page); await more(page).click(); await settled(page); await expectIds(page, [saved[33]!]);
  const calls = desktop.calls(), tasks = await counters(page); await desktop.stop(); ({ page } = await desktop.launch({ keyless: true }));
  await open(page); await expect(active(page)).not.toBeChecked(); await expectIds(page, saved.slice(0, 16));
  await active(page).check(); await settled(page); await more(page).click(); await settled(page); await more(page).click(); await settled(page); await expectIds(page, [saved[33]!]);
  for (const r of saved) expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), r.routineId)).toEqual(r);
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click(); await expect(active(page)).toBeChecked();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await open(page); await expect(active(page)).not.toBeChecked();
  expect(desktop.calls()).toBe(calls); expect(await counters(page)).toEqual(tasks); await desktop.capture('routine-active-keyless-restart');
});

test('Active routine keyboard/media/compact reads preserve chat and running work, then disconnect retains confirmed content and disables live controls', async ({ desktop }) => {
  desktop.answer(('Saved Needle line\n'.repeat(25)) + 'Tail'); const { app, page } = await desktop.launch(); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await editor(page).fill('Ordinary saved input'); await editor(page).press('Enter'); await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Tail');
  await editor(page).fill('Ordinary unsent draft'); await editor(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229 }); await expect(editor(page)).toHaveValue('Ordinary unsent draft'); await page.getByRole('button', { name: 'Pin conversation', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false'); await page.getByRole('textbox', { name: 'Filter conversations', exact: true }).fill('Conversation');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click(); await page.getByRole('textbox', { name: 'Find saved text', exact: true }).fill('Needle');
  const reading = await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(e => e.scrollTop);
  const saved = await seed(page, 0), baseline = desktop.calls(); desktop.mode('partial');
  const task = await page.evaluate(async () => (async (input: Parameters<typeof window.wivyn.proactive.admit>[0]) => {
      const result = await window.wivyn.proactive.admit(input);
      const custody = window.wivyn.proactive.confirmations!;
      const proof = await custody.reconcile(input);
      if (proof.disposition !== 'matched') throw new Error('Admission proof unavailable');
      await custody.acknowledge(proof); return result;
    })({ taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId: (await window.wivyn.getConversation()).snapshot.conversationId,
    content: 'Held independent native work', capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 } }));
  const binding = { conversationId: task.conversationId, taskId: task.taskId }; await expect.poll(() => desktop.calls()).toBe(baseline + 1);
  await open(page);
  for (const width of [760, 900]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), width);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null });
      await active(page).focus(); await page.keyboard.press('Space'); await settled(page); await expect(active(page)).toBeFocused(); await expect(active(page)).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await desktop.capture(`routine-active-${theme}-${width}`);
    }
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' }); await active(page).focus();
    expect(await active(page).evaluate(e => ({ width: getComputedStyle(e).outlineWidth, style: getComputedStyle(e).outlineStyle }))).toEqual({ width: '2px', style: 'solid' });
    await refresh(page).focus(); await page.keyboard.press('Enter'); await settled(page); await expect(refresh(page)).toBeFocused();
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  }
  await active(page).check(); await settled(page); await expectIds(page, [saved[1]!]);
  expect((await page.evaluate(binding => window.wivyn.proactive.task(binding), binding)).task.status).toBe('running');
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click(); await expect(editor(page)).toHaveValue('Ordinary unsent draft');
  await page.getByRole('textbox', { name: 'Find saved text', exact: true }).dispatchEvent('keydown', { key: 'Escape', keyCode: 229 }); await expect(page.getByRole('textbox', { name: 'Find saved text', exact: true })).toHaveValue('Needle'); await expect(page.getByRole('textbox', { name: 'Filter conversations', exact: true })).toHaveValue('Conversation');
  expect(await page.getByRole('region', { name: 'Scrollable conversation', exact: true }).evaluate(e => e.scrollTop)).toBe(reading);
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false');
  desktop.releaseGeneration(); await expect.poll(() => page.evaluate(binding => window.wivyn.proactive.task(binding).then(v => v.task.status), binding)).toBe('completed');
  const calls = desktop.calls(); await open(page); await active(page).check(); await settled(page);
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(page.getByText('Engine connection unavailable. Loaded results remain readable and searchable. Reopen Wivyn to reconnect.', { exact: true })).toBeVisible();
  await expectIds(page, [saved[1]!]); await expect(active(page)).toBeDisabled(); await expect(refresh(page)).toBeDisabled(); await expect(rows(page).getByRole('button', { name: 'Pause', exact: true })).toBeDisabled();
  expect(desktop.calls()).toBe(calls); await desktop.capture('routine-active-disconnected');
});

test('Active-routine inspection preserves absent-admission UUID/message and normal explicit same-ID recovery', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' }); await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false)); await seed(page, 0);
  await editor(page).fill('Retained active-filter admission'); await editor(page).press('Enter'); await expect(page.getByRole('alert')).toContainText('Admission unknown');
  const path = join(desktop.directory, 'desktop-pending.json'), bytes = await readFile(path, 'utf8');
  const original = (JSON.parse(bytes) as { submissions: { requestId: string; conversationId: string; message: string }[] }).submissions[0]!;
  await open(page); await active(page).check(); await settled(page); await refresh(page).click(); await settled(page); await active(page).uncheck(); await settled(page);
  expect(await readFile(path, 'utf8')).toBe(bytes);
  const retained = await page.evaluate(() => window.wivyn.getConversation());
  expect(retained.pending).toMatchObject(original); expect(retained.snapshot.requests).toHaveLength(0); expect(desktop.calls()).toBe(0);
  await desktop.stop();
  desktop.answer('Recovered once');
  ({ page } = await desktop.launch());
  await expect(editor(page)).toHaveValue(original.message);
  await page.getByRole('button', { name: 'Retry admission', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Conversation history' })).toContainText('Recovered once');
  const { snapshot } = await page.evaluate(() => window.wivyn.getConversation());
  expect(snapshot.conversationId).toBe(original.conversationId);
  expect(snapshot.requests).toHaveLength(1);
  expect(snapshot.requests[0]).toMatchObject({ requestId: original.requestId, message: original.message, outcome: { status: 'answered', answer: 'Recovered once' } });
  expect(desktop.calls()).toBe(1); await desktop.capture('routine-active-retained-admission');
});
