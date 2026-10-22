import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect, ANSWER } from './fixtures.js';
import type { Desktop } from './fixtures.js';

function captures(desktop: Desktop, app: Awaited<ReturnType<Desktop['launch']>>['app'], page: Page) {
  return async (name: string, target: Locator) => {
    for (const width of [900, 760]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560), width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await target.evaluate(el => {
        el.scrollIntoView({ block: 'start', inline: 'nearest' });
        const panel = el.closest<HTMLElement>('.memory-scroll, .capability-manager');
        if (panel) panel.scrollTop = Math.max(0, panel.scrollTop - 8);
      });
      await expect(target).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await desktop.capture(`feature-surfaces-${name}-${width}`);
    }
  };
}

test('feature surfaces: actual learned and owner memories, native editing, exact source and persisted Nova switch', async ({ desktop }) => {
  const original = 'I use Electron 中文😀 <saved>inert</saved>';
  const owner = 'Owner notebook 中文😀 <script>plain reference</script>';
  const { app, page } = await desktop.launch(); const capture = captures(desktop, app, page);
  await page.getByLabel('Message', { exact: true }).fill(original);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Wivyn response', { exact: true }).last().getByText(ANSWER, { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await window.wivyn.memory.list()).length)).toBe(1);
  const learned = (await page.evaluate(() => window.wivyn.memory.list()))[0]!;
  expect(learned.authority).toBe('automatic'); expect(learned.source.kind).toBe('auto');
  await page.getByRole('button', { name: 'Memories', exact: true }).click();
  await page.getByRole('button', { name: 'New memory', exact: true }).click();
  await page.getByLabel('Memory text', { exact: true }).fill(owner);
  await page.getByLabel('Category', { exact: true }).selectOption('decision');
  await capture('memory-editor', page.getByLabel('Memory text', { exact: true }));
  await page.getByRole('button', { name: 'Save memory', exact: true }).click();
  const records = page.getByLabel('Active memories', { exact: true });
  const manualText = records.getByText(owner, { exact: true });
  const learnedText = records.getByText(learned.text, { exact: true });
  await expect(manualText).toHaveCSS('color', 'rgb(239, 230, 214)');
  await expect(learnedText).toHaveCSS('color', 'rgb(207, 195, 238)');
  for (const target of [manualText, learnedText]) {
    await expect(target).toHaveCSS('font-size', '15px');
    await expect(target).toHaveCSS('line-height', '26.25px');
  }
  await expect(records.locator('script, saved')).toHaveCount(0);
  await expect(records.locator('ul > li[data-authority="user"]')).toHaveCount(1);
  await expect(records.locator('ul > li[data-authority="automatic"]')).toHaveCount(1);
  await capture('memory-owner', manualText); await capture('memory-learned', learnedText);
  const inspect = page.getByRole('button', { name: `Inspect automatic sources: ${learned.text} · Memory ${learned.id}`, exact: true });
  const calls = [desktop.calls(), desktop.extractionCalls()];
  await inspect.click();
  const excerpt = page.getByRole('region', { name: 'Saved user message: Original automatic source', exact: true });
  await expect(excerpt).toHaveText(original); await expect(excerpt.locator('saved')).toHaveCount(0);
  await capture('memory-source', excerpt);
  await page.getByRole('button', { name: 'Close source inspector', exact: true }).click(); await expect(inspect).toBeFocused();
  expect([desktop.calls(), desktop.extractionCalls()]).toEqual(calls);
  const control = page.getByRole('switch', { name: 'Automatic Memory', exact: true });
  await expect(control).toHaveAttribute('data-slot', 'switch'); await expect(control).toBeChecked();
  await control.click();
  await expect(control).not.toBeChecked();
  expect((await page.evaluate(() => window.wivyn.automaticMemory.status())).enabled).toBe(false);
  await expect(page.getByText('Automatic Memory: OFF', { exact: true })).toBeVisible();
  await capture('memory-switch-off', control);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await control.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  await expect(control).toBeFocused(); await expect(control).toHaveCSS('outline-width', '2px');
  await expect(control).toHaveCSS('transition-duration', '0s');
  await capture('memory-forced-reduced', control);
});

test('feature surfaces: actual Skills, instruction reader, trusted MCP details and unchanged desktop settings', async ({ desktop }) => {
  const name = 'surface-inspection'; const body = 'Read-only local instructions 中文😀\n<script>inert</script>\n' + 'Selectable instructions\n'.repeat(40);
  const file = join(dirname(desktop.directory), 'skills', name, 'SKILL.md');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `---\nname: ${name}\ndescription: Synthetic surface review\n---\n${body}`);
  const { app, page } = await desktop.launch({ skills: true, mcp: true }); const capture = captures(desktop, app, page);
  await page.getByRole('button', { name: 'Skills & actions', exact: true }).click();
  const checkbox = page.getByRole('checkbox', { name, exact: true });
  await expect(checkbox).not.toBeChecked(); await checkbox.click();
  await expect.poll(() => page.evaluate(async name => (await window.wivyn.capabilities.skills()).skills.find(s => s.name === name)?.enabled, name)).toBe(true);
  await expect(checkbox).toBeChecked();
  await capture('skill-row', checkbox.locator('..'));
  const inspect = page.getByRole('button', { name: `Inspect instructions: ${name}`, exact: true });
  await inspect.click();
  const instructions = page.getByRole('region', { name: 'Local instruction body', exact: true });
  await expect(instructions).toHaveText(body); await expect(instructions.locator('script')).toHaveCount(0);
  await expect(instructions).toHaveCSS('user-select', 'text');
  await capture('skill-instructions', instructions);
  await page.getByRole('button', { name: 'Close instruction viewer', exact: true }).click(); await expect(inspect).toBeFocused();
  const manager = page.getByRole('region', { name: 'Local MCP servers', exact: true });
  await manager.getByRole('button', { name: 'Enable trusted server', exact: true }).click();
  await manager.getByRole('button', { name: 'Connect', exact: true }).click();
  const review = manager.getByText('Review tool schema and identity', { exact: true }); await review.click();
  const schema = manager.locator('pre'); await expect(schema).toContainText('"type": "object"');
  await capture('mcp-schema', schema);
  await manager.getByRole('button', { name: 'Enable vetted read-only tool fixture_read', exact: true }).click();
  const disable = manager.getByRole('button', { name: 'Disable tool fixture_read', exact: true }); await expect(disable).toBeEnabled();
  await capture('mcp-enabled-tool', disable);
  expect(desktop.calls()).toBe(0);
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Desktop background settings', exact: true });
  await expect(settings.getByRole('checkbox', { name: 'Keep Wivyn running after closing the window', exact: true })).not.toBeChecked();
  await capture('desktop-settings', settings.getByRole('heading', { name: 'Desktop background settings', exact: true }));
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  const notification = settings.getByRole('checkbox', { name: 'Show generic system notifications', exact: true });
  await notification.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  await expect(notification).toBeFocused(); await expect(notification).toHaveCSS('outline-width', '2px');
  await capture('settings-forced-reduced', notification.locator('..'));
});
