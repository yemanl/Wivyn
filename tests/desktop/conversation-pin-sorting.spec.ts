import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page, Locator } from '@playwright/test';
import { test, expect, type Desktop } from './fixtures.js';

const row = (page: Page, id: string) => page.locator(`.conversation-row[data-conversation-id="${id}"]`);
const handle = (page: Page, id: string) => row(page, id).getByRole('button', { name: /^Reorder pinned conversation:/ });
const selected = (page: Page) => page.getByLabel('Conversation ID', { exact: true }).textContent();
const pins = (page: Page) => page.evaluate(() => window.wivyn.pins.read());
const displayed = (page: Page) => page.locator('.conversation-row').evaluateAll(rows => rows.map(r => r.getAttribute('data-conversation-id')));
async function named(page: Page, title: string, create: boolean) {
  if (create) { const old = await selected(page); await page.getByRole('button', { name: 'New conversation', exact: true }).click(); await expect.poll(() => selected(page)).not.toBe(old); }
  await page.getByRole('button', { name: 'Rename', exact: true }).click(); await page.getByLabel('Conversation title', { exact: true }).fill(title); await page.getByRole('button', { name: 'Save title', exact: true }).click();
  await expect(page.getByLabel('Current conversation', { exact: true })).toHaveText(title);
  const id = (await selected(page))!;
  const pin = page.getByRole('button', { name: 'Pin conversation', exact: true }); await expect(pin).toHaveAttribute('aria-disabled', 'false'); await pin.click();
  await expect(page.getByRole('button', { name: 'Unpin conversation', exact: true })).toHaveAttribute('aria-disabled', 'false'); return id;
}
async function start(page: Page, id: string) {
  const control = handle(page, id); await expect(control).toHaveAttribute('aria-disabled', 'false'); await control.focus(); await control.press('Space');
}
async function keyboard(page: Page, id: string, direction: 'ArrowUp' | 'ArrowDown', finish: 'Space' | 'Escape' = 'Space') {
  const control = handle(page, id); await start(page, id);
  await expect(row(page, id)).toHaveAttribute('data-pin-dragging', 'true'); await control.press(direction); await control.press(finish);
  await expect(row(page, id)).not.toHaveAttribute('data-pin-dragging', 'true');
}
function capture(desktop: Desktop, page: Page, app: Awaited<ReturnType<Desktop['launch']>>['app']) {
  return async (state: string, target: Locator) => {
    for (const width of [900, 760]) {
      const height = width === 900 ? 700 : 560;
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!), [width, height]);
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getSize())).toEqual([width, height]);
      await target.scrollIntoViewIfNeeded(); await expect(target).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await desktop.capture(`pin-sorting-${state}-${width}`);
    }
  };
}

test('pin sorting: real pointer and keyboard reorder preserve selection/draft, confirm via native API and survive complete keyless restart', async ({ desktop }) => {
  let { app, page } = await desktop.launch({ keyless: true });
  const a = await named(page, 'Alpha', false), b = await named(page, 'Beta', true), c = await named(page, 'Gamma', true);
  const registry = (await page.evaluate(() => window.wivyn.listConversations())).conversations;
  await expect.poll(() => displayed(page)).toEqual([a, b, c]);
  for (const id of [a, b, c]) await expect(row(page, id)).toHaveRole('listitem');
  await page.getByLabel('Message', { exact: true }).fill('Gamma unsent draft 中文');
  const first = (await handle(page, a).boundingBox())!, last = (await row(page, c).boundingBox())!;
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2); await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2 + 8, { steps: 4 });
  await expect(row(page, a)).toHaveAttribute('data-pin-dragging', 'true');
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 12 }); await page.mouse.up();
  await expect.poll(async () => (await pins(page)).conversationIds).toEqual([b, c, a]);
  await expect.poll(() => displayed(page)).toEqual([b, c, a]); expect((await pins(page)).manualOrder).toBe(true);
  expect(await selected(page)).toBe(c); await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Gamma unsent draft 中文');
  await keyboard(page, a, 'ArrowUp');
  await expect.poll(async () => (await pins(page)).conversationIds).toEqual([b, a, c]);
  await expect.poll(() => displayed(page)).toEqual([b, a, c]); await expect(handle(page, a)).toBeFocused();
  await capture(desktop, page, app)('confirmed-order', handle(page, a));
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' }); await handle(page, a).focus();
  await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab'); await expect(handle(page, a)).toBeFocused();
  await expect(handle(page, a)).toHaveCSS('outline-width', '2px'); await capture(desktop, page, app)('forced-reduced', handle(page, a));
  expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(registry); expect(desktop.calls()).toBe(0);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true }));
  await expect.poll(() => displayed(page)).toEqual([b, a, c]); expect(await selected(page)).toBe(c);
  expect((await pins(page)).manualOrder).toBe(true); expect((await page.evaluate(() => window.wivyn.listConversations())).conversations).toEqual(registry);
  expect(desktop.calls()).toBe(0); await capture(desktop, page, app)('keyless-reopen', handle(page, a));
});

test('pin sorting: filtered slots, Escape, composition229 and changed source cancel without selecting or replaying work', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const a = await named(page, 'Visible Alpha', false), b = await named(page, 'Hidden Beta', true), c = await named(page, 'Visible Gamma', true);
  await row(page, b).locator('button[data-slot="sidebar-menu-button"]').click();
  await expect(page.getByLabel('Conversation ID', { exact: true })).toHaveText(b); await page.getByLabel('Message', { exact: true }).fill('Hidden Beta ordinary draft');
  const filter = page.getByLabel('Filter conversations', { exact: true }); await filter.fill('Visible');
  await keyboard(page, c, 'ArrowUp'); await expect.poll(async () => (await pins(page)).conversationIds).toEqual([c, b, a]);
  await expect.poll(() => displayed(page)).toEqual([c, a]); await expect(page.getByLabel('Conversation ID', { exact: true })).toHaveText(b);
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Hidden Beta ordinary draft');
  const before = await pins(page);
  await keyboard(page, c, 'ArrowDown', 'Escape'); expect(await pins(page)).toEqual(before); await expect(handle(page, c)).toBeFocused();
  await handle(page, c).dispatchEvent('compositionstart'); await handle(page, c).dispatchEvent('keydown', { key: ' ', code: 'Space' }); await handle(page, c).dispatchEvent('compositionend');
  for (const patch of [{ isComposing: true }, { keyCode: 229 }]) await handle(page, c).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ...patch });
  await expect(row(page, c)).not.toHaveAttribute('data-pin-dragging', 'true'); expect(await pins(page)).toEqual(before);
  await start(page, c); await expect(row(page, c)).toHaveAttribute('data-pin-dragging', 'true');
  await page.evaluate(input => window.wivyn.pins.reorder(input), { expectedRevision: before.revision, conversationIds: [a, b, c] });
  await expect.poll(() => displayed(page)).toEqual([a, c]); await expect(row(page, c)).not.toHaveAttribute('data-pin-dragging', 'true'); await expect(handle(page, c)).toBeFocused();
  const changed = await pins(page);
  await start(page, c); await expect(row(page, c)).toHaveAttribute('data-pin-dragging', 'true');
  await filter.fill('zero matches'); await expect(filter).toBeFocused(); await expect(page.locator('.conversation-row')).toHaveCount(0);
  expect(await pins(page)).toEqual(changed); await filter.fill('Visible');
  await capture(desktop, page, app)('filtered-slots', handle(page, a));
  const owner = Number(await readFile(join(desktop.directory, 'engine.lock/owner'), 'utf8')); process.kill(owner, 'SIGTERM');
  await expect(page.locator('.connection[role="status"]')).toContainText('Engine disconnected');
  await expect(handle(page, a)).toBeDisabled(); await expect(page.locator('.conversation-pin-status')).toContainText('last confirmed');
  await expect.poll(() => displayed(page)).toEqual([a, c]); await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Hidden Beta ordinary draft');
  expect(desktop.calls()).toBe(0); await capture(desktop, page, app)('disconnected', handle(page, a));
});
