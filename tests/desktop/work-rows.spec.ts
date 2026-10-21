import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ElectronApplication, Locator, Page, TestInfo } from '@playwright/test';
import { test, expect, type Desktop } from './fixtures.js';

// The two comparison journeys use only pre-#126 public UI/bridge contracts.
// Run identical test source at baseline and candidate; the host binds artifacts
// to checkout SHA/diff. The third journey asserts candidate-specific styling.
const REPORT = 'Synthetic row report needle 中文 <img src=x>\n' + 'Selectable saved answer line.\n'.repeat(60);
const instructions = 'Synthetic instructions 中文 <script>inert</script> ' + 'wrapped-public-context-'.repeat(20);
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const answer = (page: Page) => region(page, 'Scrollable committed answer');
async function open(page: Page, tab: 'Inbox' | 'Tasks' | 'Routines') {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: tab, exact: true }).click();
}
async function captures(desktop: Desktop, app: ElectronApplication, page: Page, info: TestInfo) {
  const images: unknown[] = [];
  return {
    async state(state: string, target?: Locator) {
      for (const [width, height] of [[900, 700], [760, 560]] as const) {
        await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [width, height] as [number, number]);
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (target) await target.scrollIntoViewIfNeeded();
        const name = `work-rows-${state}-${width}`;
        await desktop.capture(name);
        const path = info.outputPath(`${name}.png`);
        images.push({ state, path, sha256: createHash('sha256').update(await readFile(path)).digest('hex'),
          ...await page.evaluate(() => ({ viewport: { width: innerWidth, height: innerHeight }, forcedColors: matchMedia('(forced-colors: active)').matches, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches })) });
      }
    },
    async finish() {
      const paths = ['apps/renderer/src/components/WorkRow.tsx', 'apps/renderer/src/components/ui/item.tsx', 'apps/renderer/src/components/ui/separator.tsx',
        'apps/renderer/src/features/inbox/Inbox.tsx', 'apps/renderer/src/features/routines/RoutineCenter.tsx', 'apps/renderer/src/features/tasks/TaskHistory.tsx', 'apps/renderer/src/features/activity/ActivityView.tsx', 'apps/renderer/src/style.css', 'pnpm-lock.yaml'];
      const sourceFiles = [];
      for (const path of paths) {
        try { sourceFiles.push({ path, sha256: createHash('sha256').update(await readFile(resolve(import.meta.dirname, '../..', path))).digest('hex') }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; sourceFiles.push({ path, absent: true }); }
      }
      await info.attach('work-rows-capture-index.json', { contentType: 'application/json', body: Buffer.from(JSON.stringify({
        schemaVersion: 1, synthetic: true, nativeElectron: true, sourceSha: null, diffDigest: null,
        sourceBinding: 'Host binds source-file and identical spec hashes to actual baseline/candidate checkout SHA/diff.',
        specSha256: createHash('sha256').update(await readFile(import.meta.filename)).digest('hex'), sourceFiles,
        environment: await app.evaluate(() => ({ platform: process.platform, arch: process.arch, versions: process.versions })), images,
      }, null, 2)) });
    },
  };
}

test('work rows comparison: native routine receipt/task/Back, Inbox decisions and both committed-report entry points', async ({ desktop }, info) => {
  desktop.answer(REPORT);
  const { page, app } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const conversationId = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  const routine = await page.evaluate(async ({ conversationId, instructions }) => {
    const p = await window.wivyn.proactive.propose({ conversationId, proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0,
      title: 'Synthetic row plan', content: instructions, schedule: { kind: 'once', at: '2099-10-19T09:00:00.000Z', zone: 'UTC' }, capabilities: [], budget: { modelRequests: 3, toolCalls: 0, durationMs: 60000 } });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
  }, { conversationId, instructions });
  await page.getByLabel('Message', { exact: true }).fill('Retained ordinary draft');
  await open(page, 'Routines');
  const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  await expect(row).toContainText(instructions);
  const run = row.getByRole('button', { name: 'Run now', exact: true });
  await expect(run).toBeEnabled(); await run.focus();
  await run.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await expect(region(page, 'Requested routine run')).toHaveCount(0);
  await page.keyboard.press('Space');
  const receipt = region(page, 'Requested routine run');
  await expect(receipt).toBeVisible();
  await expect.poll(() => page.evaluate(async routineId => {
    const o = (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items[0];
    if (!o?.taskId) return null;
    return (await window.wivyn.proactive.task({ conversationId: (await window.wivyn.getConversation()).snapshot.conversationId, taskId: o.taskId })).task.status;
  }, routine.routineId)).toBe('completed');
  const occurrence = (await page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }), routine.routineId)).items[0]!;
  const detail = await page.evaluate(binding => window.wivyn.proactive.task(binding), { conversationId, taskId: occurrence.taskId! });
  const resultId = detail.resultId!;
  await receipt.getByRole('button', { name: 'Refresh run status', exact: true }).click();
  const read = receipt.getByRole('button', { name: 'Open requested run task', exact: true });
  await expect(read).toHaveAttribute('aria-disabled', 'false');
  const capture = await captures(desktop, app, page, info);
  await capture.state('routine-receipt', read);
  await region(page, 'Routines').getByRole('button', { name: 'Refresh routines', exact: true }).click();
  await expect(row.locator(`[data-occurrence-id="${occurrence.occurrenceId}"]`)).toContainText('saved revision 1');
  await capture.state('routine-occurrence', row.getByRole('heading', { name: 'Synthetic row plan', exact: true }));
  await read.focus(); await page.keyboard.press('Enter');
  const backRun = page.getByRole('button', { name: 'Back to routine runs', exact: true });
  await expect(backRun).toBeFocused(); await expect(backRun).toBeInViewport();
  await expect(answer(page)).toHaveText(REPORT);
  await region(page, 'Committed task result').getByRole('button', { name: 'Find in result', exact: true }).click();
  const query = page.getByLabel('Find saved result text', { exact: true }); await query.fill('needle');
  const readerTop = await answer(page).evaluate(el => { el.scrollTop = 90; return el.scrollTop; });
  await query.focus();
  // Refresh history is an ordinary update, not a new result selection.
  await region(page, 'Task history').getByRole('button', { name: 'Refresh first page', exact: true }).click();
  await expect(query).toHaveValue('needle');
  expect(await answer(page).evaluate(el => el.scrollTop)).toBe(readerTop);
  await capture.state('task-history', page.getByRole('list', { name: 'Task summaries', exact: true }));
  await capture.state('task-report', query);
  await backRun.click(); await expect(read).toBeFocused(); await expect(read).toBeInViewport();
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Retained ordinary draft');
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  const summary = page.getByRole('list', { name: 'Task summaries', exact: true }).locator(':scope > li').filter({ hasText: instructions.slice(0, 80) });
  await summary.getByRole('button', { name: 'View committed result', exact: true }).click();
  await expect(answer(page)).toHaveText(REPORT);
  await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', resultId);
  await capture.state('skills-history', summary);
  await capture.state('skills-report', answer(page));
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  // Delivery has its own Engine wake; wait before taking read/hidden baselines.
  await expect.poll(() => page.evaluate(async resultId => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.some(i => i.target.kind === 'result' && i.target.resultId === resultId), resultId)).toBe(true);
  const items = (await page.evaluate(() => window.wivyn.proactive.inbox({ hidden: false, limit: 32 }))).items;
  const item = items.find(i => i.target.kind === 'result' && i.target.resultId === resultId)!;
  const calls = desktop.calls();
  await open(page, 'Inbox');
  const inbox = region(page, 'Inbox');
  const savedRows = inbox.getByRole('list', { name: 'Saved updates', exact: true }).locator(':scope > li');
  await expect(savedRows).toHaveCount(items.length);
  await savedRows.nth(items.findIndex(i => i.itemId === item.itemId)).getByRole('button', { name: 'Task result', exact: true }).click();
  await expect(answer(page)).toHaveText(REPORT);
  await region(page, 'Update details').getByRole('button', { name: 'Find in result', exact: true }).click();
  await query.fill('needle');
  expect(await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).toEqual(item);
  await capture.state('inbox-unread-selected', savedRows.nth(items.findIndex(i => i.itemId === item.itemId)));
  await capture.state('inbox-detail', query);
  const unread = inbox.getByLabel('Show only unread updates', { exact: true });
  await unread.focus(); await page.keyboard.press('Space');
  await expect(unread).toBeChecked();
  await region(page, 'Update details').getByRole('button', { name: 'Mark read', exact: true }).click();
  await expect(region(page, 'Update details')).toContainText('outside the current filter');
  await expect(query).toHaveValue('needle');
  expect((await page.evaluate(itemId => window.wivyn.proactive.inboxItem({ itemId }), item.itemId)).read).toBe(true);
  await unread.uncheck();
  await expect(inbox.getByRole('button', { name: 'Refresh inbox', exact: true })).toHaveAttribute('aria-disabled', 'false');
  await capture.state('inbox-read-selected', savedRows.nth(items.findIndex(i => i.itemId === item.itemId)));
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  const markUnread = region(page, 'Update details').getByRole('button', { name: 'Mark unread', exact: true });
  await markUnread.focus(); await expect(markUnread).toBeFocused();
  expect(await markUnread.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
  await capture.state('inbox-forced-reduced', markUnread);
  expect(desktop.calls()).toBe(calls);
  await capture.finish();
});

test('work rows comparison: actual native tool Activity keeps observations separate from the authoritative answer', async ({ desktop }, info) => {
  desktop.mode('tools');
  const { page, app } = await desktop.launch({ workspace: true });
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  await page.getByLabel('Message', { exact: true }).fill('Read the synthetic fixture');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const tools = page.getByRole('list', { name: 'Tool activity', exact: true });
  await expect(tools).toContainText('read_text_file: completed');
  const activity = region(page, 'Agent activity');
  await expect(activity.getByRole('list', { name: 'Recent request outcomes', exact: true })).toHaveCount(0);
  await expect(page.locator('.assistant-message > p')).not.toBeEmpty();
  const calls = desktop.calls();
  const capture = await captures(desktop, app, page, info); await capture.state('tool-activity', tools);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await capture.state('tool-forced-reduced', tools);
  expect(desktop.calls()).toBe(calls); await capture.finish();
});

test('work rows: native Inbox li styling preserves pale unread state and visible compact keyboard focus', async ({ desktop }) => {
  const { page, app } = await desktop.launch();
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const result = await page.evaluate(async () => {
    const input = { conversationId: (await window.wivyn.getConversation()).snapshot.conversationId, taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), content: 'Synthetic compact row', capabilities: [], retryOf: null, budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 } };
    const task = await window.wivyn.proactive.admit(input), proof = await window.wivyn.proactive.confirmations!.reconcile(input);
    if (proof.disposition !== 'matched') throw new Error('Exact task proof unavailable');
    await window.wivyn.proactive.confirmations!.acknowledge(proof); return task;
  });
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.proactive.inbox({ hidden: false, limit: 32 })).items.length)).toBe(1);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
  await open(page, 'Inbox');
  const rows = region(page, 'Inbox').getByRole('list', { name: 'Saved updates', exact: true }).locator(':scope > li');
  await expect(rows).toHaveCount(1); await expect(rows).toHaveAttribute('data-slot', 'item');
  const dot = rows.locator('.work-row-unread'); await expect(dot).toHaveCount(1); await expect(dot).toHaveAttribute('aria-hidden', 'true');
  expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(207, 195, 238)');
  expect(await rows.evaluate(el => ({ background: getComputedStyle(el).backgroundColor, shadow: getComputedStyle(el).boxShadow, clamped: getComputedStyle(el.querySelector('[data-slot="item-description"]')!).webkitLineClamp }))).toEqual({ background: 'rgb(22, 17, 29)', shadow: 'none', clamped: 'none' });
  const select = rows.getByRole('button', { name: 'Task result', exact: true }); await select.focus(); await page.keyboard.press('Enter');
  const completed = await page.evaluate(binding => window.wivyn.proactive.task(binding), { conversationId: result.conversationId, taskId: result.taskId });
  await expect(page.locator('.result-answer')).toHaveAttribute('data-result-id', completed.resultId!);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await select.focus(); await expect(select).toBeInViewport();
  expect(await select.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
  expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await desktop.capture('work-rows-native-compact-focus');
});
