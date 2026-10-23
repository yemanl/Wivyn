import { captureDesign } from './design-capture.js';
import { test, expect } from './fixtures.js';
import type { Page } from '@playwright/test';
import type { Routine } from '@wivyn/contracts';
const center = (p: Page) => p.getByRole('region', { name: 'Routines', exact: true });
const tools = (p: Page) => p.getByRole('group', { name: 'Tools for the modified plan', exact: true });
const editor = (p: Page) => p.getByRole('form', { name: 'Modify routine', exact: true });
const review = (p: Page) => editor(p).getByRole('button', { name: 'Review modified plan', exact: true });
const awaiting = (p: Page) => center(p).getByRole('list', { name: 'Plans awaiting confirmation', exact: true });
const row = (p: Page, r: Routine) => center(p).locator(`[data-routine-id="${r.routineId}"]`);
async function open(p: Page) {
  await p.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await p.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(center(p).getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function seed(p: Page) {
  return p.evaluate(async () => {
    await window.wivyn.automaticMemory.setEnabled(false);
    const conversationId = (await window.wivyn.getConversation()).snapshot.conversationId;
    const preview = await window.wivyn.proactive.propose({ conversationId, routineId: crypto.randomUUID(), proposalId: crypto.randomUUID(), expectedRevision: 0,
      title: 'Repair existing authority', content: 'Search Web', capabilities: await window.wivyn.proactive.capabilities(), budget: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-20T09:00:00.000Z' } });
    const r = await window.wivyn.proactive.confirm({ proposalId: preview.proposalId, digest: preview.digest, expectedRevision: 0 });
    return window.wivyn.proactive.pause({ routineId: r.routineId, expectedRevision: r.revision, requestId: crypto.randomUUID() });
  });
}
async function current(p: Page, r: Routine) { return p.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), r.routineId); }
async function run(p: Page, r: Routine, earlier: string[] = []) {
  await row(p, r).getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(() => p.evaluate(async ({ routineId, earlier }) => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId && !earlier.includes(o.taskId))?.taskId ?? null, { routineId: r.routineId, earlier })).not.toBeNull();
  const occurrence = await p.evaluate(async ({ routineId, earlier }) => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId && !earlier.includes(o.taskId))!, { routineId: r.routineId, earlier });
  const binding = { conversationId: r.conversationId, taskId: occurrence.taskId! };
  await expect.poll(() => p.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  const task = await p.evaluate(b => window.wivyn.proactive.task(b), binding);
  const result = await p.evaluate(resultId => window.wivyn.proactive.result({ resultId }), task.resultId!);
  await expect.poll(() => p.evaluate(async ({ routineId, occurrenceId }) => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.occurrenceId === occurrenceId)?.status, occurrence)).toBe('settled');
  return { binding, task, result };
}

test('repair a paused confirmed routine after workspace removal, separately confirm selected Web and empty revisions, execute and recover identical outcomes keyless', async ({ desktop }) => {
  desktop.mode('execution'); let { app, page } = await desktop.launch({ execution: true, workspace: true });
  const original = await seed(page); expect(original.capabilities).toHaveLength(2);
  // Existing trusted startup configuration removes workspace implementations; no permission restoration.
  await desktop.stop(); ({ app, page } = await desktop.launch({ execution: true }));
  await open(page); await row(page, original).getByRole('button', { name: 'Modify plan', exact: true }).click();
  const missing = tools(page).getByRole('checkbox', { name: /Unavailable saved selection: Read workspace/ });
  await expect(missing).toBeChecked(); const captured = original.capabilities.find(c => c.label.startsWith('Read workspace'))!;
  await expect(tools(page)).toContainText(captured.id); await expect(review(page)).toHaveAttribute('aria-disabled', 'true');
  await captureDesign(desktop, app, page, 'routine-unavailable-capability-repair', missing);
  const before = desktop.calls(); const history = await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), original.conversationId);
  await missing.focus(); await page.keyboard.press('Space'); await expect(missing).toHaveCount(0);
  await expect(tools(page).getByRole('button', { name: 'Refresh routine capabilities', exact: true })).toBeFocused();
  await expect(tools(page).getByRole('checkbox', { name: /Web research/ })).toBeChecked();
  await expect(editor(page)).toContainText('including a previously paused plan');
  await review(page).focus(); await page.keyboard.press('Enter');
  const confirm = awaiting(page).getByRole('button', { name: 'Confirm this exact plan', exact: true });
  await expect(confirm).toBeEnabled(); await expect(confirm).toBeFocused(); await expect(confirm).toBeInViewport();
  await expect(awaiting(page)).toContainText('Web research'); await expect(awaiting(page)).not.toContainText('Read workspace'); await expect(awaiting(page)).toContainText('123.457 seconds');
  const preview = await page.evaluate(async routineId => { const page = await window.wivyn.proactive.pendingProposals({ limit: 32 }); const p = page.items.find(p => p.routineId === routineId)!; return window.wivyn.proactive.proposal({ proposalId: p.proposalId }); }, original.routineId);
  expect(preview.proposal).toMatchObject({ routineId: original.routineId, conversationId: original.conversationId, expectedRevision: original.revision, budget: original.budget });
  expect(await current(page, original)).toEqual(original); expect(desktop.calls()).toBe(before);
  expect(await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), original.conversationId)).toEqual(history);
  await page.keyboard.press('Space');
  await expect.poll(() => current(page, original)).toMatchObject({ revision: original.revision + 1, status: 'active' });
  const repaired = await current(page, original); expect(repaired.capabilities).toEqual(original.capabilities.filter(c => c.label === 'Web research'));
  const selected = await run(page, repaired);
  const answer = JSON.parse(selected.result.answer); expect(answer.offered).toContain('web_search'); expect(answer.offered).not.toContain('read_text_file'); expect(answer.offered).not.toContain('propose_text_action');
  expect(JSON.stringify(answer.results)).toContain('SYNTHETIC_WEB_FACT_73'); expect(selected.task.execution).toMatchObject({ limit: original.budget, modelRequests: 2, toolCalls: 1 });
  // Live revocation makes successful-empty discovery. Remove the final saved pair explicitly.
  await page.evaluate(() => window.wivyn.execution.revokeWeb()); await row(page, repaired).getByRole('button', { name: 'Modify plan', exact: true }).click();
  await expect(tools(page).getByText('No capabilities currently available.', { exact: true })).toBeVisible();
  const finalSaved = tools(page).getByRole('checkbox', { name: /Unavailable saved selection: Web research/ }); await finalSaved.focus(); await page.keyboard.press('Space');
  await expect(finalSaved).toHaveCount(0); await expect(review(page)).toHaveAttribute('aria-disabled', 'false');
  await review(page).click(); await expect(awaiting(page)).toContainText('Tools: None'); await awaiting(page).getByRole('button', { name: 'Confirm this exact plan', exact: true }).click();
  await expect.poll(() => current(page, repaired)).toMatchObject({ revision: repaired.revision + 1, capabilities: [] });
  const empty = await current(page, repaired);
  await page.evaluate(() => window.wivyn.execution.setWeb(true)); // Later grants cannot enter the empty revision.
  const omitted = await run(page, empty, [selected.binding.taskId]);
  const emptyAnswer = JSON.parse(omitted.result.answer); expect(emptyAnswer.offered).toEqual([]); expect(JSON.stringify(emptyAnswer.results)).toContain('not available'); expect(omitted.task.execution!.toolCalls).toBe(0);
  expect(await page.evaluate(b => window.wivyn.proactive.task(b), selected.binding)).toEqual(selected.task);
  const calls = desktop.calls(); await desktop.stop(); ({ page } = await desktop.launch({ keyless: true, execution: true }));
  expect(await current(page, empty)).toEqual(empty);
  for (const saved of [selected, omitted]) {
    expect(await page.evaluate(b => window.wivyn.proactive.task(b), saved.binding)).toEqual(saved.task);
    expect(await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), saved.result.resultId)).toEqual(saved.result);
  }
  await open(page); expect(desktop.calls()).toBe(calls); await desktop.capture('routine-repair-native-subset-empty-keyless');
});

test('repair refresh preserves none/new grants, compact keyboard/media usability and leaving an edit performs no mutation', async ({ desktop }) => {
  desktop.mode('execution'); const { app, page } = await desktop.launch({ execution: true, workspace: true });
  const routine = await seed(page); await page.evaluate(() => window.wivyn.execution.revokeWeb()); await open(page);
  const baseline = desktop.calls();
  for (const size of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [...size] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
      await row(page, routine).getByRole('button', { name: 'Modify plan', exact: true }).click();
      const unavailable = tools(page).getByRole('checkbox', { name: /Unavailable saved selection: Web research/ });
      await unavailable.focus(); await page.keyboard.press('Space');
      const refresh = tools(page).getByRole('button', { name: 'Refresh routine capabilities', exact: true }); await expect(refresh).toBeFocused(); await expect(refresh).toBeInViewport();
      expect(await refresh.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
      await tools(page).getByRole('checkbox', { name: /Read workspace/ }).uncheck();
      await page.evaluate(() => window.wivyn.execution.setWeb(true)); await refresh.focus(); await page.keyboard.press('Enter');
      await expect(tools(page).getByRole('checkbox', { name: /Web research/ })).not.toBeChecked(); await expect(tools(page).getByRole('checkbox', { name: /Read workspace/ })).not.toBeChecked();
      await expect(refresh).toBeFocused(); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await review(page).focus(); await review(page).dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true }); await expect(editor(page)).toBeVisible(); await expect(awaiting(page).getByRole('button')).toHaveCount(0);
      await page.getByRole('button', { name: 'Cancel modifications', exact: true }).focus(); await page.keyboard.press('Space'); await expect(editor(page)).toHaveCount(0);
      await expect(center(page).getByRole('button', { name: 'Refresh routines', exact: true })).toBeFocused();
      await page.evaluate(() => window.wivyn.execution.revokeWeb());
    }
  }
  expect(await current(page, routine)).toEqual(routine); expect(desktop.calls()).toBe(baseline);
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), routine.conversationId)).items).toEqual([]);
  // Inspect one fresh exact preview in both compact sizes before a separate keyboard confirmation.
  await row(page, routine).getByRole('button', { name: 'Modify plan', exact: true }).click();
  const obsolete = tools(page).getByRole('checkbox', { name: /Unavailable saved selection: Web research/ });
  await obsolete.focus(); await page.keyboard.press('Space');
  await review(page).focus(); await page.keyboard.press('Enter');
  const confirm = awaiting(page).getByRole('button', { name: 'Confirm this exact plan', exact: true });
  await expect(confirm).toBeFocused();
  for (const size of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [...size] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await confirm.focus(); await expect(confirm).toBeInViewport(); expect(await confirm.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  expect(await current(page, routine)).toEqual(routine); await page.keyboard.press('Space');
  await expect.poll(() => current(page, routine)).toMatchObject({ revision: routine.revision + 1, status: 'active' });
  expect(desktop.calls()).toBe(baseline); expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), routine.conversationId)).items).toEqual([]);
  await desktop.capture('routine-repair-keyboard-media-separate-confirmation');
});

test('confirming a repaired paused once plan within grace truthfully permits immediate scheduled work without Run now', async ({ desktop }) => {
  desktop.mode('execution'); const { page } = await desktop.launch({ execution: true, workspace: true });
  const original = await seed(page); await page.evaluate(() => window.wivyn.execution.revokeWeb());
  await open(page); await row(page, original).getByRole('button', { name: 'Modify plan', exact: true }).click();
  const unavailable = tools(page).getByRole('checkbox', { name: /Unavailable saved selection: Web research/ });
  await unavailable.focus(); await page.keyboard.press('Space');
  const due = new Date(Date.now() - 1000).toISOString();
  await editor(page).getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true }).fill(due);
  const instructions = editor(page).getByLabel('Instructions', { exact: true });
  await expect(instructions).toHaveAccessibleName('Instructions'); await instructions.fill('Inspect offered tools without requesting any');
  await expect(instructions).toHaveValue('Inspect offered tools without requesting any'); await expect(instructions).toHaveAccessibleName('Instructions');
  const before = desktop.calls(); await review(page).click();
  await expect(awaiting(page)).toContainText('Confirming activates normal scheduling');
  await expect(awaiting(page)).toContainText('Eligible due work may start immediately'); await expect(awaiting(page)).toContainText('Run now is a separate explicit operation');
  expect(await current(page, original)).toEqual(original); expect(desktop.calls()).toBe(before);
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId }), original.conversationId)).items).toEqual([]);
  const confirm = awaiting(page).getByRole('button', { name: 'Confirm this exact plan', exact: true }); await confirm.focus(); await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.taskId)?.taskId ?? null, original.routineId)).not.toBeNull();
  const runs = await page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }), original.routineId);
  expect(runs.items).toHaveLength(1); const occurrence = runs.items[0]!;
  expect(occurrence).toMatchObject({ kind: 'scheduled', revision: original.revision + 1, scheduledAt: due });
  const binding = { taskId: occurrence.taskId!, conversationId: original.conversationId };
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  const completed = await page.evaluate(b => window.wivyn.proactive.task(b), binding);
  expect(completed.execution).toMatchObject({ limit: original.budget, modelRequests: 1, toolCalls: 0 }); expect(desktop.calls() - before).toBe(1);
  const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), completed.resultId!);
  expect(result).toMatchObject({ taskId: binding.taskId, routineId: original.routineId, occurrenceId: occurrence.occurrenceId });
  await desktop.capture('routine-repair-due-confirmation-scheduled-work');
});
